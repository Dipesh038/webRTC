/**
 * WebSocket client for the signaling server.
 *
 * One instance lives for the whole app session (see SignalingProvider), which
 * is what lets "Create room" on the landing page and "join" on the room page
 * share a socket — the room would otherwise be torn down mid-navigation.
 *
 * Reconnection is automatic with exponential backoff and jitter. On reconnect
 * it re-issues the last join so a dropped socket recovers without user action.
 * Note what this does *not* affect: an established RTCPeerConnection keeps
 * running throughout, because by then the peers no longer need the server.
 */

import {
  PROTOCOL_VERSION,
  type ClientMessage,
  type IceCandidatePayload,
  type ServerMessage,
  type SessionDescriptionPayload,
} from '@shared/protocol';
import type { SignalingStatus } from '../types';
import { Emitter } from './emitter';
import { resolveSignalingUrl } from './env';
import { createLogger, describeError } from './logger';

const log = createLogger('signaling');

const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 15_000;
const PING_INTERVAL_MS = 20_000;
/** Give up presenting "reconnecting" after this many consecutive failures. */
const MAX_RECONNECT_ATTEMPTS = 12;

export interface SignalingEvents {
  status: SignalingStatus;
  message: ServerMessage;
  /** Round-trip time to the signaling server, in ms. */
  latency: number;
}

/** What to re-send after an unexpected disconnect. */
type PendingIntent = { kind: 'create' } | { kind: 'join'; roomId: string } | null;

export class SignalingClient {
  private socket: WebSocket | null = null;
  private status: SignalingStatus = 'idle';
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private disposed = false;
  private intent: PendingIntent = null;
  /** Buffered while the socket is down; flushed on open. */
  private outbox: ClientMessage[] = [];

  readonly events = new Emitter<SignalingEvents>();

  constructor(private readonly clientId: string) {}

  get currentStatus(): SignalingStatus {
    return this.status;
  }

  get isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  connect(): void {
    if (this.disposed) return;
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const url = resolveSignalingUrl();
    this.setStatus(this.reconnectAttempts === 0 ? 'connecting' : 'reconnecting');
    log.info(`connecting to ${url}`);

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (error) {
      log.error(`could not open WebSocket: ${describeError(error)}`);
      this.setStatus('error');
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;

    socket.onopen = () => {
      // A socket that opened after dispose() (or after we moved on to a newer
      // one) must not be adopted.
      if (this.disposed || this.socket !== socket) {
        socket.close();
        return;
      }
      log.info('signaling connected');
      this.reconnectAttempts = 0;
      this.setStatus('connected');
      this.startPing();
      this.resumeIntent();
      this.flushOutbox();
    };

    socket.onmessage = (event) => {
      if (this.disposed || this.socket !== socket) return;
      if (typeof event.data !== 'string') return;

      let parsed: ServerMessage;
      try {
        parsed = JSON.parse(event.data) as ServerMessage;
      } catch {
        log.warn('discarded non-JSON frame from signaling server');
        return;
      }
      if (typeof parsed?.type !== 'string') {
        log.warn('discarded frame with no type');
        return;
      }

      if (parsed.type === 'pong') {
        this.events.emit('latency', Math.max(0, Date.now() - parsed.t));
        return;
      }

      // Remember where we are, so a reconnect resumes the right room.
      if (parsed.type === 'room-created' || parsed.type === 'room-joined') {
        this.intent = { kind: 'join', roomId: parsed.roomId };
      }
      // A fatal error means retrying the same join is pointless.
      if (parsed.type === 'error' && parsed.fatal) {
        this.intent = null;
      }

      this.events.emit('message', parsed);
    };

    socket.onerror = () => {
      // The error event carries no useful detail by design (it would leak
      // cross-origin information); 'close' follows with the real story.
      if (this.socket === socket) log.warn('signaling socket error');
    };

    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.stopPing();
      this.socket = null;

      if (this.disposed) {
        this.setStatus('closed');
        return;
      }

      log.warn(`signaling closed (code ${event.code}${event.reason ? `: ${event.reason}` : ''})`);

      // 1000 = we closed it deliberately. Anything else is worth retrying.
      if (event.code === 1000) {
        this.setStatus('closed');
        return;
      }

      this.setStatus('reconnecting');
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;

    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      log.error('giving up on signaling reconnection');
      this.setStatus('error');
      return;
    }

    // Exponential backoff with jitter: without the jitter, two peers dropped by
    // the same network blip would retry in lockstep forever.
    const base = Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * 2 ** this.reconnectAttempts);
    const delay = Math.round(base * (0.7 + Math.random() * 0.6));
    this.reconnectAttempts += 1;

    log.info(`reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  /** Re-assert room membership after the socket came back. */
  private resumeIntent(): void {
    if (!this.intent) return;
    if (this.intent.kind === 'create') {
      this.send({ type: 'create-room', clientId: this.clientId, protocol: PROTOCOL_VERSION });
    } else {
      log.info(`re-joining room ${this.intent.roomId} after reconnect`);
      this.send({ type: 'join-room', roomId: this.intent.roomId, clientId: this.clientId, protocol: PROTOCOL_VERSION });
    }
  }

  createRoom(): void {
    this.intent = { kind: 'create' };
    this.send({ type: 'create-room', clientId: this.clientId, protocol: PROTOCOL_VERSION });
  }

  joinRoom(roomId: string): void {
    this.intent = { kind: 'join', roomId };
    this.send({ type: 'join-room', roomId, clientId: this.clientId, protocol: PROTOCOL_VERSION });
  }

  leaveRoom(): void {
    this.intent = null;
    this.send({ type: 'leave-room' });
  }

  sendDescription(description: SessionDescriptionPayload): void {
    this.send({ type: description.type, description });
  }

  sendIceCandidate(candidate: IceCandidatePayload | null): void {
    this.send({ type: 'ice-candidate', candidate });
  }

  /**
   * Queue a message when the socket is down.
   *
   * Only room intent is worth replaying — an SDP or ICE candidate from before a
   * disconnect describes a negotiation that is already stale, and delivering it
   * late would confuse the peer. So those are dropped.
   */
  private send(message: ClientMessage): void {
    if (this.disposed) return;

    if (this.socket?.readyState === WebSocket.OPEN) {
      try {
        this.socket.send(JSON.stringify(message));
      } catch (error) {
        log.warn(`failed to send ${message.type}: ${describeError(error)}`);
      }
      return;
    }

    if (message.type === 'create-room' || message.type === 'join-room') {
      // Replace rather than append: only the latest intent is meaningful.
      this.outbox = this.outbox.filter((queued) => queued.type !== 'create-room' && queued.type !== 'join-room');
      this.outbox.push(message);
      log.debug(`queued ${message.type} until the socket reopens`);
      this.connect();
      return;
    }

    log.debug(`dropped ${message.type}: signaling socket is not open`);
  }

  private flushOutbox(): void {
    if (this.outbox.length === 0) return;
    const queued = this.outbox;
    this.outbox = [];
    for (const message of queued) this.send(message);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.send({ type: 'ping', t: Date.now() });
      }
    }, PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private setStatus(status: SignalingStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.events.emit('status', status);
  }

  /** Permanent teardown. The instance is unusable afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPing();

    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close(1000, 'client disposed');
      }
    }

    this.setStatus('closed');
    this.events.removeAll();
  }
}
