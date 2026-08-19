/**
 * The signaling wire protocol, shared verbatim by the Node server and the
 * browser client so the two can never drift apart.
 *
 * Scope discipline matters here: every message in this file exists purely to
 * help two browsers *find* each other. Once the RTCPeerConnection is up, the
 * audio, video and chat traffic leaves the signaling server entirely and flows
 * peer-to-peer. Nothing in this protocol carries media, and nothing should be
 * added to it that does.
 *
 * This module must stay dependency-free and side-effect-free: it is compiled
 * into both a Node ESM build and a browser bundle.
 */

/** Bumped on breaking wire changes; the server rejects mismatched clients. */
export const PROTOCOL_VERSION = 1;

/** A room is a strictly two-person space. This is enforced server-side. */
export const MAX_PARTICIPANTS_PER_ROOM = 2;

/**
 * Room-ID alphabet: uppercase Crockford-style base32 with the visually
 * ambiguous characters removed (no 0/O, no 1/I/L, no U). Room IDs get read
 * aloud and retyped, so legibility beats entropy density.
 *
 * 30 symbols ^ 6 places ≈ 7.3e8 combinations. Room IDs are short-lived
 * handles, not secrets — see the security section of the README.
 */
export const ROOM_ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ROOM_ID_LENGTH = 6;
export const ROOM_ID_REGEX = /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/;

/** Client IDs are 16 random bytes, hex encoded. Used to reclaim a slot after a
 *  dropped socket (see RoomManager.join). */
export const CLIENT_ID_REGEX = /^[0-9a-f]{32}$/;

// --- Payload size ceilings -------------------------------------------------
// Every one of these is enforced on the server before a message is acted on.
// An SDP blob with bundled candidates is a few KB in practice; the ceiling is
// generous but finite so a client cannot exhaust server memory.

export const MAX_SDP_BYTES = 64 * 1024;
export const MAX_CANDIDATE_BYTES = 1024;
export const MAX_SDP_MID_BYTES = 64;
export const MAX_UFRAG_BYTES = 256;
/** Hard cap on any single WebSocket frame, applied by `ws` itself. */
export const MAX_WS_PAYLOAD_BYTES = 96 * 1024;

// --- Liveness --------------------------------------------------------------

/** How often the server pings each socket. */
export const HEARTBEAT_INTERVAL_MS = 25_000;
/** A socket that has not ponged within this window is terminated. */
export const HEARTBEAT_TIMEOUT_MS = 60_000;

// --- Chat (travels over the WebRTC DataChannel, never over signaling) ------

export const CHAT_MAX_CHARS = 2000;

// ---------------------------------------------------------------------------
// Payload shapes
// ---------------------------------------------------------------------------

/** A structurally validated subset of RTCSessionDescriptionInit. */
export interface SessionDescriptionPayload {
  type: 'offer' | 'answer';
  sdp: string;
}

/** A structurally validated subset of RTCIceCandidateInit. */
export interface IceCandidatePayload {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment?: string | null;
}

export type PeerLeftReason =
  | 'left'
  | 'disconnected'
  | 'timeout'
  | 'replaced';

export type SignalErrorCode =
  | 'INVALID_MESSAGE'
  | 'UNSUPPORTED_PROTOCOL'
  | 'INVALID_ROOM_ID'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'ALREADY_IN_ROOM'
  | 'NOT_IN_ROOM'
  | 'NO_PEER'
  | 'RATE_LIMITED'
  | 'CAPACITY'
  | 'INTERNAL';

/** Copy shown to end users. The server never leaks internals in `message`. */
export const SIGNAL_ERROR_TEXT: Record<SignalErrorCode, string> = {
  INVALID_MESSAGE: 'The signaling server rejected a malformed message.',
  UNSUPPORTED_PROTOCOL: 'This app version is out of date. Please reload the page.',
  INVALID_ROOM_ID: 'That room code is not valid. Codes are 6 characters long.',
  ROOM_NOT_FOUND: 'That room does not exist. It may have expired — ask for a new link.',
  ROOM_FULL: 'Room is full. Only two participants are allowed.',
  ALREADY_IN_ROOM: 'You are already in this room.',
  NOT_IN_ROOM: 'You are not in a room yet.',
  NO_PEER: 'There is nobody else in this room yet.',
  RATE_LIMITED: 'Too many messages were sent too quickly. Slowing down.',
  CAPACITY: 'The server is at capacity. Please try again in a moment.',
  INTERNAL: 'The signaling server hit an unexpected error.',
};

// ---------------------------------------------------------------------------
// Browser -> server
// ---------------------------------------------------------------------------

export type ClientMessage =
  /** Allocate a fresh room ID and place the caller in it as first participant. */
  | { type: 'create-room'; clientId: string; protocol?: number }
  /** Enter an existing room, or reclaim a slot whose socket died. */
  | { type: 'join-room'; roomId: string; clientId: string; protocol?: number }
  /** Voluntary exit. The socket may stay open (e.g. to create another room). */
  | { type: 'leave-room' }
  | { type: 'offer'; description: SessionDescriptionPayload }
  | { type: 'answer'; description: SessionDescriptionPayload }
  /** `candidate: null` is the end-of-candidates marker. */
  | { type: 'ice-candidate'; candidate: IceCandidatePayload | null }
  | { type: 'ping'; t: number };

export type ClientMessageType = ClientMessage['type'];

// ---------------------------------------------------------------------------
// Server -> browser
// ---------------------------------------------------------------------------

/**
 * Perfect-negotiation role. Exactly one peer in a room is `polite`.
 *
 * The polite peer yields when both sides happen to offer at the same moment
 * (glare): it rolls its own offer back and accepts the other. The impolite
 * peer ignores the colliding offer and presses on. Assigning the roles here,
 * from the single authority that knows the room's membership, removes any
 * need for the browsers to negotiate roles between themselves.
 */
export interface RoomMembership {
  roomId: string;
  clientId: string;
  polite: boolean;
  peerPresent: boolean;
}

export type ServerMessage =
  | ({ type: 'room-created' } & RoomMembership)
  | ({ type: 'room-joined' } & RoomMembership)
  | { type: 'peer-joined' }
  | { type: 'peer-left'; reason: PeerLeftReason }
  | { type: 'offer'; description: SessionDescriptionPayload }
  | { type: 'answer'; description: SessionDescriptionPayload }
  | { type: 'ice-candidate'; candidate: IceCandidatePayload | null }
  | { type: 'error'; code: SignalErrorCode; message: string; fatal: boolean }
  | { type: 'pong'; t: number };

export type ServerMessageType = ServerMessage['type'];

// ---------------------------------------------------------------------------
// ICE configuration (HTTP, not WebSocket)
// ---------------------------------------------------------------------------

export interface IceServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface IceConfigResponse {
  iceServers: IceServerConfig[];
  /** Seconds until minted TURN credentials expire; null when TURN is static or absent. */
  ttl: number | null;
  /** Whether any relay candidate source is configured at all. */
  turnConfigured: boolean;
  /** Mirrors FORCE_TURN_RELAY — the client sets iceTransportPolicy accordingly. */
  forceRelay: boolean;
}

// ---------------------------------------------------------------------------
// Helpers (shared so client and server agree on what "valid" means)
// ---------------------------------------------------------------------------

/**
 * Coerce human input into a candidate room ID: uppercase, and drop anything
 * outside the alphabet so `abc-123`, `ABC 123` and a pasted invite URL's tail
 * all normalise to the same thing. Does not guarantee validity — call
 * `isValidRoomId` afterwards.
 */
export function normalizeRoomId(raw: string): string {
  return raw
    .toUpperCase()
    .split('')
    .filter((ch) => ROOM_ID_ALPHABET.includes(ch))
    .join('')
    .slice(0, ROOM_ID_LENGTH);
}

export function isValidRoomId(value: unknown): value is string {
  return typeof value === 'string' && ROOM_ID_REGEX.test(value);
}
