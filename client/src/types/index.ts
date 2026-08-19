/**
 * Client-side view models.
 *
 * The distinction this file exists to keep sharp: `SignalingStatus` describes
 * the WebSocket to the *server*, and `RTCPeerConnectionState` describes the
 * direct link to the *peer*. They are independent. The signaling socket can
 * drop while a call continues perfectly happily, because by then the media is
 * flowing browser-to-browser and the server is no longer in the path.
 */

import type { SignalErrorCode } from '@shared/protocol';

/** State of the WebSocket to the signaling server. */
export type SignalingStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'closed'
  | 'error';

/** Where we are in the room lifecycle. */
export type RoomStatus =
  | 'idle'
  | 'joining'
  | 'waiting-for-peer'
  | 'peer-present'
  | 'left'
  | 'error';

/** The single status the UI surfaces, derived from the three states above. */
export type CallStatus =
  | 'initialising'
  | 'waiting-for-peer'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'failed'
  | 'ended';

export interface AppError {
  /** Machine-readable; drives which recovery affordance is offered. */
  code: SignalErrorCode | MediaErrorCode | 'PEER_FAILED' | 'ICE_FAILED' | 'UNSUPPORTED_BROWSER' | 'NETWORK' | 'UNKNOWN';
  /** Shown to the user. Written to be understandable without WebRTC knowledge. */
  message: string;
  /** Raw underlying detail. Rendered only in debug mode. */
  detail?: string;
  /** Whether the user must leave the room to recover. */
  fatal: boolean;
}

export type MediaErrorCode =
  | 'PERMISSION_DENIED'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_BUSY'
  | 'INSECURE_CONTEXT'
  | 'MEDIA_UNSUPPORTED'
  | 'SCREEN_SHARE_UNSUPPORTED'
  | 'MEDIA_UNKNOWN';

/**
 * What is feeding the single video sender.
 *
 * Camera and screen are mutually exclusive by design: there is one
 * pre-negotiated video transceiver, and swapping its track is what keeps
 * screen sharing free of renegotiation. A second simultaneous video stream
 * would need a second transceiver and a full offer/answer round trip.
 */
export type VideoSource = 'camera' | 'screen' | null;

/**
 * The three pre-negotiated senders.
 *
 * `mic` and `screenAudio` are deliberately separate: muting your voice must
 * not silence the video you are presenting, and vice versa.
 */
export type TrackSlot = 'mic' | 'video' | 'screenAudio';

/** Which local tracks are live right now, and what the video one is. */
export interface MediaState {
  audio: boolean;
  video: boolean;
  /** True when `video` is a screen capture rather than a camera. */
  screen: boolean;
  /** True when the screen share is also carrying system/tab audio. */
  screenAudio: boolean;
}

export interface ChatMessage {
  id: string;
  author: 'you' | 'peer';
  text: string;
  /** Epoch ms, from the sender's clock. Display only — never trusted for ordering. */
  ts: number;
}

/** How the two peers ended up connected. Read from getStats(). */
export type ConnectionPath = 'unknown' | 'direct' | 'nat-traversal' | 'relayed';

export interface ConnectionStats {
  path: ConnectionPath;
  localCandidateType: string | null;
  remoteCandidateType: string | null;
  /** Negotiated transport for the selected pair, e.g. udp / tcp. */
  protocol: string | null;
  /** Round-trip time in ms, or null before the first measurement. */
  roundTripMs: number | null;
  outboundKbps: number | null;
  inboundKbps: number | null;
  packetsLost: number | null;
  /** Resolution of the inbound video track, when one is flowing. */
  remoteVideoSize: { width: number; height: number } | null;
  availableOutgoingKbps: number | null;
}

export const EMPTY_STATS: ConnectionStats = {
  path: 'unknown',
  localCandidateType: null,
  remoteCandidateType: null,
  protocol: null,
  roundTripMs: null,
  outboundKbps: null,
  inboundKbps: null,
  packetsLost: null,
  remoteVideoSize: null,
  availableOutgoingKbps: null,
};
