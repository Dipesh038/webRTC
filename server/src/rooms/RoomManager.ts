/**
 * In-memory room registry.
 *
 * A room is nothing more than a two-slot mailbox that lets exactly two
 * browsers hand each other SDP and ICE candidates. It holds no media, no chat
 * and no history, and it disappears once both participants are gone.
 *
 * Single-process by design. Horizontal scaling would mean moving this state to
 * Redis and forwarding messages over pub/sub — see "Known limitations" in the
 * README.
 */

import type { WebSocket } from 'ws';
import {
  MAX_PARTICIPANTS_PER_ROOM,
  type PeerLeftReason,
} from '../../../shared/protocol.js';
import { generateUniqueRoomId } from './roomId.js';
import { createLogger } from '../logger.js';

const log = createLogger('rooms');

export interface Participant {
  clientId: string;
  socket: WebSocket;
  /** Perfect-negotiation role. Exactly one participant per room is polite. */
  polite: boolean;
  joinedAt: number;
}

export interface Room {
  id: string;
  createdAt: number;
  participants: Map<string, Participant>;
  /** Timestamp the room last became empty; null while occupied. */
  emptySince: number | null;
}

export type JoinFailure =
  | { ok: false; code: 'ROOM_NOT_FOUND' }
  | { ok: false; code: 'ROOM_FULL' }
  | { ok: false; code: 'CAPACITY' };

export type JoinSuccess = {
  ok: true;
  room: Room;
  participant: Participant;
  /** The other occupant, if any — the message target for offers and candidates. */
  peer: Participant | null;
  /** True when this join displaced a stale socket held by the same clientId. */
  reclaimed: boolean;
};

export type JoinResult = JoinSuccess | JoinFailure;

export interface RoomManagerOptions {
  maxRooms: number;
  /** Grace period before an empty room is swept, in ms. */
  emptyTtlMs: number;
  sweepIntervalMs?: number;
}

/** ws readyState OPEN, without importing the ws enum into a hot path. */
const WS_OPEN = 1;

export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  /** clientId -> roomId, so a socket close can be resolved in O(1). */
  private readonly clientRooms = new Map<string, string>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: RoomManagerOptions) {}

  get roomCount(): number {
    return this.rooms.size;
  }

  get participantCount(): number {
    return this.clientRooms.size;
  }

  /** Start the periodic sweep for rooms whose grace period has expired. */
  start(): void {
    if (this.sweepTimer) return;
    const interval = this.options.sweepIntervalMs ?? 30_000;
    this.sweepTimer = setInterval(() => this.sweepExpiredRooms(), interval);
    // Never hold the event loop open just to run housekeeping.
    this.sweepTimer.unref?.();
  }

  stop(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  has(roomId: string): boolean {
    return this.rooms.has(roomId);
  }

  getRoom(roomId: string): Room | undefined {
    return this.rooms.get(roomId);
  }

  /**
   * Allocate a room and place `clientId` in it. Returns null when the server
   * is at capacity or ID generation somehow failed.
   */
  createRoom(clientId: string, socket: WebSocket): JoinResult {
    if (this.rooms.size >= this.options.maxRooms) {
      log.warn(`refusing create-room: at capacity (${this.rooms.size} rooms)`);
      return { ok: false, code: 'CAPACITY' };
    }

    const roomId = generateUniqueRoomId((id) => this.rooms.has(id));
    if (!roomId) {
      log.error('room ID generation failed after repeated collisions');
      return { ok: false, code: 'CAPACITY' };
    }

    const room: Room = {
      id: roomId,
      createdAt: Date.now(),
      participants: new Map(),
      emptySince: Date.now(),
    };
    this.rooms.set(roomId, room);
    log.info(`room ${roomId} created`);

    return this.join(roomId, clientId, socket);
  }

  /**
   * Place a participant into an existing room.
   *
   * Reclaim rule: if a participant with the same `clientId` is already present
   * but its socket is no longer OPEN, this join replaces it rather than being
   * rejected as ROOM_FULL. That is what makes a transient network drop
   * recoverable — without it, a client whose socket died would be locked out of
   * its own room until the server noticed the close. A slot whose socket is
   * still live is never stolen, so this cannot be used to evict a healthy peer.
   */
  join(roomId: string, clientId: string, socket: WebSocket): JoinResult {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, code: 'ROOM_NOT_FOUND' };

    const existing = room.participants.get(clientId);
    let reclaimed = false;

    if (existing) {
      if (existing.socket === socket) {
        // Idempotent re-join on the same socket: hand back current state.
        return {
          ok: true,
          room,
          participant: existing,
          peer: this.findPeer(room, clientId),
          reclaimed: false,
        };
      }
      if (existing.socket.readyState === WS_OPEN) {
        // A live socket already owns this identity. Treat as a full room
        // rather than letting a duplicate tab hijack the slot.
        return { ok: false, code: 'ROOM_FULL' };
      }
      // Stale socket — take the slot back, keeping the original role so the
      // peer's perfect-negotiation assumptions stay valid.
      room.participants.delete(clientId);
      reclaimed = true;
    }

    if (room.participants.size >= MAX_PARTICIPANTS_PER_ROOM) {
      return { ok: false, code: 'ROOM_FULL' };
    }

    const peer = this.firstParticipant(room);
    // Roles must always be complementary. Deriving the new participant's role
    // from the incumbent's — rather than from "am I first?" — keeps that true
    // even when the original first participant left and someone else joined.
    const polite = existing ? existing.polite : peer ? !peer.polite : false;

    const participant: Participant = {
      clientId,
      socket,
      polite,
      joinedAt: Date.now(),
    };

    room.participants.set(clientId, participant);
    room.emptySince = null;
    this.clientRooms.set(clientId, roomId);

    log.info(
      `client ${short(clientId)} ${reclaimed ? 'reclaimed slot in' : 'joined'} room ${roomId} ` +
        `(${room.participants.size}/${MAX_PARTICIPANTS_PER_ROOM}, polite=${polite})`,
    );

    return { ok: true, room, participant, peer, reclaimed };
  }

  /**
   * Remove a participant. Returns the room and the peer that should be told,
   * or null when the client was not in a room.
   */
  leave(clientId: string): { room: Room; peer: Participant | null } | null {
    const roomId = this.clientRooms.get(clientId);
    if (!roomId) return null;

    this.clientRooms.delete(clientId);

    const room = this.rooms.get(roomId);
    if (!room) return null;

    room.participants.delete(clientId);
    const peer = this.firstParticipant(room);

    if (room.participants.size === 0) {
      // Do not delete immediately. The grace period is what lets the last
      // participant refresh the page without the room evaporating underneath
      // them; the sweeper collects it if nobody comes back.
      room.emptySince = Date.now();
      if (this.options.emptyTtlMs === 0) {
        this.rooms.delete(roomId);
        log.info(`room ${roomId} closed (empty)`);
      } else {
        log.debug(`room ${roomId} empty, holding for ${this.options.emptyTtlMs}ms`);
      }
    }

    log.info(`client ${short(clientId)} left room ${roomId}`);
    return { room, peer };
  }

  /** The other participant in `room`, or null. */
  findPeer(room: Room, clientId: string): Participant | null {
    for (const participant of room.participants.values()) {
      if (participant.clientId !== clientId) return participant;
    }
    return null;
  }

  roomIdFor(clientId: string): string | undefined {
    return this.clientRooms.get(clientId);
  }

  private firstParticipant(room: Room): Participant | null {
    for (const participant of room.participants.values()) return participant;
    return null;
  }

  /** Drop empty rooms whose grace period has elapsed. */
  sweepExpiredRooms(now = Date.now()): number {
    let removed = 0;
    for (const [roomId, room] of this.rooms) {
      if (room.participants.size > 0 || room.emptySince === null) continue;
      if (now - room.emptySince >= this.options.emptyTtlMs) {
        this.rooms.delete(roomId);
        removed += 1;
        log.debug(`room ${roomId} swept after grace period`);
      }
    }
    if (removed > 0) log.info(`swept ${removed} expired room(s); ${this.rooms.size} remain`);
    return removed;
  }

  /** Drop everything. Used on shutdown. */
  clear(): void {
    this.rooms.clear();
    this.clientRooms.clear();
  }
}

function short(clientId: string): string {
  return clientId.slice(0, 8);
}
