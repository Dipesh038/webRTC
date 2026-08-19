/**
 * The little protocol spoken over the WebRTC DataChannel.
 *
 * Everything here travels peer-to-peer. The signaling server never sees a chat
 * message — it has already dropped out of the path by the time this channel is
 * open. That is the whole point of using a DataChannel rather than relaying
 * chat over the WebSocket.
 *
 * The peer is still just a remote browser, so its frames get the same
 * treatment as any other untrusted input: parsed defensively, bounded, and
 * stripped of control characters before they reach the DOM.
 */

import { CHAT_MAX_CHARS } from '@shared/protocol';
import type { MediaState } from '../types';

export type DataMessage =
  | { kind: 'chat'; id: string; text: string; ts: number }
  /** Lets the peer's tile say "camera off" instantly instead of waiting for
   *  RTP to stop and the remote track to fire `mute`. `screen` also tells the
   *  receiver to letterbox the video rather than crop it — a shared document
   *  cropped to fill a 16:9 tile would lose its edges. */
  | { kind: 'media-state'; audio: boolean; video: boolean; screen: boolean; screenAudio: boolean };

/*
 * Built via the RegExp constructor so the source file contains no literal
 * control characters (which would be invisible and easy to break in review).
 *   - C0/C1 controls, deliberately keeping \t (0009) and \n (000A).
 *   - Bidi overrides and isolates, which can visually reverse displayed text.
 */
const CONTROL_CHARS = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F]', 'g');
const BIDI_CONTROLS = new RegExp('[\\u202A-\\u202E\\u2066-\\u2069]', 'g');

/**
 * Clean an incoming or outgoing chat string.
 *
 * XSS protection itself comes from React rendering this as a text node, never
 * as HTML — no `dangerouslySetInnerHTML` touches chat anywhere in this app.
 * This function handles the rest: characters that corrupt the display even
 * when treated as text, and an unbounded length used to blow up the layout.
 */
export function sanitizeChatText(raw: string): string {
  return raw.replace(CONTROL_CHARS, '').replace(BIDI_CONTROLS, '').slice(0, CHAT_MAX_CHARS);
}

/** Serialize for the wire. */
export function encodeDataMessage(message: DataMessage): string {
  return JSON.stringify(message);
}

/**
 * Parse a frame from the peer. Returns null for anything unrecognised rather
 * than throwing — a garbled frame should be ignored, not kill the channel.
 */
export function decodeDataMessage(raw: unknown): DataMessage | null {
  if (typeof raw !== 'string' || raw.length > CHAT_MAX_CHARS * 4) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null) return null;
  const candidate = parsed as Record<string, unknown>;

  if (candidate.kind === 'chat') {
    const text = typeof candidate.text === 'string' ? sanitizeChatText(candidate.text) : '';
    if (text.trim().length === 0) return null;
    return {
      kind: 'chat',
      // The peer's id becomes a React key, so constrain it rather than
      // trusting whatever arrived.
      id: typeof candidate.id === 'string' && candidate.id.length > 0
        ? candidate.id.slice(0, 64)
        : crypto.randomUUID(),
      text,
      ts: typeof candidate.ts === 'number' && Number.isFinite(candidate.ts) ? candidate.ts : Date.now(),
    };
  }

  if (candidate.kind === 'media-state') {
    return {
      kind: 'media-state',
      audio: candidate.audio === true,
      video: candidate.video === true,
      // Absent from older peers, which simply means "not a screen share".
      screen: candidate.screen === true,
      screenAudio: candidate.screenAudio === true,
    };
  }

  return null;
}

export function mediaStateMessage(state: MediaState): DataMessage {
  return {
    kind: 'media-state',
    audio: state.audio,
    video: state.video,
    screen: state.screen,
    screenAudio: state.screenAudio,
  };
}
