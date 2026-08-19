/**
 * The signaling server.
 *
 * What it does: accepts WebSocket connections, validates every frame, keeps a
 * two-slot room registry, and forwards SDP offers/answers and ICE candidates
 * between the two occupants of a room.
 *
 * What it deliberately does not do: touch media. Once the two browsers have
 * exchanged descriptions and candidates, audio, video and DataChannel chat
 * flow directly between them (or via TURN when no direct path exists). No
 * media byte ever reaches this process, which is why a single small instance
 * can support a large number of concurrent calls.
 */

import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  MAX_WS_PAYLOAD_BYTES,
  SIGNAL_ERROR_TEXT,
  type PeerLeftReason,
  type ServerMessage,
  type SignalErrorCode,
} from '../../../shared/protocol.js';
import { RoomManager, type Participant, type Room } from '../rooms/RoomManager.js';
import { createLogger, describeError } from '../logger.js';
import { isSupportedProtocol, parseClientMessage, type ValidatedClientMessage } from './schemas.js';
import { TokenBucket } from './rateLimit.js';

const log = createLogger('signal');

/** Per-socket bookkeeping, kept beside the socket rather than monkey-patched onto it. */
interface Connection {
  /** Stable handle for logs; distinct from the client-chosen clientId. */
  socketId: string;
  socket: WebSocket;
  bucket: TokenBucket;
  /** Set once the socket has joined a room. */
  clientId: string | null;
  roomId: string | null;
  isAlive: boolean;
  lastSeen: number;
  remote: string;
}

export interface SignalingServerOptions {
  rooms: RoomManager;
  allowedOrigins: string[];
  isProduction: boolean;
  rateLimitBurst: number;
  rateLimitPerSecond: number;
}

export class SignalingServer {
  private readonly wss: WebSocketServer;
  private readonly connections = new Map<WebSocket, Connection>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(
    httpServer: HttpServer,
    private readonly options: SignalingServerOptions,
  ) {
    this.wss = new WebSocketServer({
      server: httpServer,
      path: '/ws',
      // `ws` enforces this before a frame is ever handed to us, so an
      // oversized payload is dropped at the protocol layer.
      maxPayload: MAX_WS_PAYLOAD_BYTES,
      // Compression is off: SDP frames are small and infrequent, and
      // permessage-deflate costs memory per connection.
      perMessageDeflate: false,
      verifyClient: (info, done) => this.verifyClient(info, done),
    });

    this.wss.on('connection', (socket, request) => this.handleConnection(socket, request));
    this.wss.on('error', (error) => log.error(`WebSocketServer error: ${describeError(error)}`));

    this.startHeartbeat();
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  /**
   * Origin allowlist for the upgrade handshake.
   *
   * Browsers always send Origin, and it cannot be forged by page script, so
   * this keeps a random third-party site from opening signaling sockets on a
   * visitor's behalf. It is not an authentication mechanism — non-browser
   * clients can send any Origin they like — and it is not relied on as one.
   */
  private verifyClient(
    info: { origin?: string; req: IncomingMessage; secure: boolean },
    done: (result: boolean, code?: number, message?: string) => void,
  ): void {
    const origin = info.origin ?? info.req.headers.origin;

    // Non-browser clients (curl, tests, health probes) send no Origin at all.
    // Allowed outside production; in production every client is a browser.
    if (!origin) {
      done(!this.options.isProduction, 403, 'Origin required');
      return;
    }

    if (this.isOriginAllowed(origin)) {
      done(true);
      return;
    }

    log.warn(`rejected WebSocket upgrade from disallowed origin: ${origin}`);
    done(false, 403, 'Origin not allowed');
  }

  private isOriginAllowed(origin: string): boolean {
    if (this.options.allowedOrigins.includes(origin)) return true;

    // In development, accept any loopback origin so `vite --host`, a second
    // browser profile on a different port, or a LAN IP all just work.
    if (!this.options.isProduction) {
      try {
        const { hostname } = new URL(origin);
        return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
      } catch {
        return false;
      }
    }

    return false;
  }

  private handleConnection(socket: WebSocket, request: IncomingMessage): void {
    const connection: Connection = {
      socketId: randomUUID(),
      socket,
      bucket: new TokenBucket(this.options.rateLimitBurst, this.options.rateLimitPerSecond),
      clientId: null,
      roomId: null,
      isAlive: true,
      lastSeen: Date.now(),
      remote: describeRemote(request),
    };
    this.connections.set(socket, connection);

    log.debug(`socket ${short(connection.socketId)} connected from ${connection.remote}`);

    socket.on('message', (data, isBinary) => {
      // Every inbound frame is wrapped: a throw here would otherwise reach the
      // 'error' event of the socket and, for some failure modes, the process.
      try {
        this.handleMessage(connection, data, isBinary);
      } catch (error) {
        log.error(`unhandled error while processing message: ${describeError(error)}`);
        this.sendError(connection, 'INTERNAL', false);
      }
    });

    socket.on('pong', () => {
      connection.isAlive = true;
      connection.lastSeen = Date.now();
    });

    socket.on('close', (code) => {
      log.debug(`socket ${short(connection.socketId)} closed (code ${code})`);
      this.cleanupConnection(connection, 'disconnected');
    });

    socket.on('error', (error) => {
      log.warn(`socket ${short(connection.socketId)} error: ${describeError(error)}`);
      // 'close' always follows 'error'; cleanup happens there.
    });
  }

  private handleMessage(connection: Connection, data: RawData, isBinary: boolean): void {
    connection.lastSeen = Date.now();
    connection.isAlive = true;

    if (isBinary) {
      this.sendError(connection, 'INVALID_MESSAGE', false);
      return;
    }

    if (!connection.bucket.tryConsume()) {
      log.warn(`rate limiting socket ${short(connection.socketId)} from ${connection.remote}`);
      this.sendError(connection, 'RATE_LIMITED', false);
      return;
    }

    const parsed = parseClientMessage(data.toString());
    if (!parsed.ok) {
      log.warn(`invalid message from ${short(connection.socketId)}: ${parsed.reason}`);
      this.sendError(connection, 'INVALID_MESSAGE', false);
      return;
    }

    this.route(connection, parsed.message);
  }

  private route(connection: Connection, message: ValidatedClientMessage): void {
    switch (message.type) {
      case 'ping':
        this.send(connection.socket, { type: 'pong', t: message.t });
        return;

      case 'create-room':
        this.handleCreateRoom(connection, message.clientId, message.protocol);
        return;

      case 'join-room':
        this.handleJoinRoom(connection, message.roomId, message.clientId, message.protocol);
        return;

      case 'leave-room':
        this.handleLeaveRoom(connection);
        return;

      case 'offer':
      case 'answer':
        this.relayDescription(connection, message.type, message.description);
        return;

      case 'ice-candidate':
        this.relayCandidate(connection, message.candidate);
        return;
    }
  }

  private handleCreateRoom(connection: Connection, clientId: string, protocol: number | undefined): void {
    if (!isSupportedProtocol(protocol)) {
      this.sendError(connection, 'UNSUPPORTED_PROTOCOL', true);
      return;
    }
    if (connection.roomId) {
      // The socket is reused across create/join, so leave the previous room
      // first rather than rejecting — this is the "create another room after
      // hanging up" path, not an error.
      this.handleLeaveRoom(connection);
    }

    const result = this.options.rooms.createRoom(clientId, connection.socket);
    if (!result.ok) {
      this.sendError(connection, result.code, false);
      return;
    }

    connection.clientId = clientId;
    connection.roomId = result.room.id;

    this.send(connection.socket, {
      type: 'room-created',
      roomId: result.room.id,
      clientId,
      polite: result.participant.polite,
      peerPresent: false,
    });
  }

  private handleJoinRoom(
    connection: Connection,
    roomId: string,
    clientId: string,
    protocol: number | undefined,
  ): void {
    if (!isSupportedProtocol(protocol)) {
      this.sendError(connection, 'UNSUPPORTED_PROTOCOL', true);
      return;
    }

    // Already in the requested room on this socket: reply idempotently so a
    // client that navigated from the landing page into /room/:id does not have
    // to special-case its own freshly created room.
    if (connection.roomId === roomId && connection.clientId === clientId) {
      const room = this.options.rooms.getRoom(roomId);
      if (room) {
        this.send(connection.socket, {
          type: 'room-joined',
          roomId,
          clientId,
          polite: room.participants.get(clientId)?.polite ?? false,
          peerPresent: this.options.rooms.findPeer(room, clientId) !== null,
        });
        return;
      }
    }

    if (connection.roomId && connection.roomId !== roomId) {
      this.handleLeaveRoom(connection);
    }

    const result = this.options.rooms.join(roomId, clientId, connection.socket);
    if (!result.ok) {
      // ROOM_NOT_FOUND and ROOM_FULL are terminal for this attempt: the client
      // should show a message and offer to go back, not silently retry.
      this.sendError(connection, result.code, true);
      return;
    }

    connection.clientId = clientId;
    connection.roomId = roomId;

    const peer = result.peer;

    this.send(connection.socket, {
      type: 'room-joined',
      roomId,
      clientId,
      polite: result.participant.polite,
      peerPresent: peer !== null,
    });

    if (peer) {
      // Tell the incumbent someone arrived. It is the impolite peer's cue to
      // start negotiation (the client decides that from its own `polite` flag).
      this.send(peer.socket, { type: 'peer-joined' });
    }
  }

  private handleLeaveRoom(connection: Connection): void {
    const { clientId } = connection;
    if (!clientId || !connection.roomId) return;

    const result = this.options.rooms.leave(clientId);
    connection.roomId = null;

    if (result?.peer) {
      this.send(result.peer.socket, { type: 'peer-left', reason: 'left' });
    }
  }

  /** Forward an SDP offer or answer to the room's other occupant, unmodified. */
  private relayDescription(
    connection: Connection,
    type: 'offer' | 'answer',
    description: { type: 'offer' | 'answer'; sdp: string },
  ): void {
    const context = this.requireRoom(connection);
    if (!context) return;

    const { peer } = context;
    if (!peer) {
      this.sendError(connection, 'NO_PEER', false);
      return;
    }

    // The declared message type and the description's own type must agree;
    // a mismatch means a confused or hostile client.
    if (description.type !== type) {
      log.warn(`description type mismatch from ${short(connection.socketId)}`);
      this.sendError(connection, 'INVALID_MESSAGE', false);
      return;
    }

    log.debug(`relaying ${type} in room ${context.room.id} (${description.sdp.length} bytes)`);
    this.send(peer.socket, { type, description } as ServerMessage);
  }

  private relayCandidate(
    connection: Connection,
    candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } | null,
  ): void {
    const context = this.requireRoom(connection);
    if (!context) return;

    const { peer } = context;
    // Candidates race ahead of the peer joining all the time. Dropping them
    // silently is correct: ICE will produce more, and the peer will have the
    // remote description by then.
    if (!peer) return;

    this.send(peer.socket, { type: 'ice-candidate', candidate });
  }

  /** Resolve the caller's current room, or report NOT_IN_ROOM. */
  private requireRoom(connection: Connection): { room: Room; peer: Participant | null } | null {
    const { clientId, roomId } = connection;
    if (!clientId || !roomId) {
      this.sendError(connection, 'NOT_IN_ROOM', false);
      return null;
    }

    const room = this.options.rooms.getRoom(roomId);
    if (!room || !room.participants.has(clientId)) {
      // The room expired or the participant was swept out from under us.
      connection.roomId = null;
      this.sendError(connection, 'ROOM_NOT_FOUND', true);
      return null;
    }

    return { room, peer: this.options.rooms.findPeer(room, clientId) };
  }

  private cleanupConnection(connection: Connection, reason: PeerLeftReason): void {
    this.connections.delete(connection.socket);

    const { clientId, roomId } = connection;
    if (!clientId || !roomId) return;

    const room = this.options.rooms.getRoom(roomId);
    // Only tear down the membership if this socket still owns it. If the client
    // already reclaimed its slot on a newer socket, this stale close must not
    // evict the live one.
    if (room?.participants.get(clientId)?.socket !== connection.socket) {
      log.debug(`stale close for ${short(clientId)} in ${roomId}; slot already reclaimed`);
      return;
    }

    const result = this.options.rooms.leave(clientId);
    connection.roomId = null;

    if (result?.peer) {
      this.send(result.peer.socket, { type: 'peer-left', reason });
    }
  }

  /**
   * Ping every socket on an interval and terminate the ones that stopped
   * answering. Without this, a laptop that suspends or a connection that dies
   * without a FIN would hold a room slot indefinitely.
   */
  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const connection of this.connections.values()) {
        if (!connection.isAlive && now - connection.lastSeen > HEARTBEAT_TIMEOUT_MS) {
          log.info(`terminating unresponsive socket ${short(connection.socketId)}`);
          this.cleanupConnection(connection, 'timeout');
          connection.socket.terminate();
          continue;
        }

        connection.isAlive = false;
        try {
          connection.socket.ping();
        } catch (error) {
          log.debug(`ping failed for ${short(connection.socketId)}: ${describeError(error)}`);
        }
      }
    }, HEARTBEAT_INTERVAL_MS);

    this.heartbeatTimer.unref?.();
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState !== socket.OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch (error) {
      log.warn(`send failed: ${describeError(error)}`);
    }
  }

  /**
   * Errors carry a stable machine code plus pre-approved user-facing copy.
   * Internal detail (validation paths, stack traces) stays in the server log.
   */
  private sendError(connection: Connection, code: SignalErrorCode, fatal: boolean): void {
    this.send(connection.socket, {
      type: 'error',
      code,
      message: SIGNAL_ERROR_TEXT[code],
      fatal,
    });
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    for (const connection of this.connections.values()) {
      try {
        connection.socket.close(1001, 'Server shutting down');
      } catch {
        connection.socket.terminate();
      }
    }
    this.connections.clear();

    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}

function short(id: string): string {
  return id.slice(0, 8);
}

function describeRemote(request: IncomingMessage): string {
  // X-Forwarded-For is only meaningful behind a trusted proxy; it is used for
  // log correlation only and never for an access-control decision.
  const forwarded = request.headers['x-forwarded-for'];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0];
  return (first?.trim() || request.socket.remoteAddress || 'unknown').slice(0, 64);
}
