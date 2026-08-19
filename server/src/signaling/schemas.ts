/**
 * Structural validation for every inbound signaling frame.
 *
 * The rule this file enforces: nothing from a browser is trusted. Each message
 * must parse into a known shape, with bounded string lengths, before any
 * handler sees it. `strict()` also rejects unknown keys, so a client cannot
 * smuggle extra fields through the relay to its peer.
 *
 * The server does not parse SDP semantically — it is a relay, and re-deriving
 * WebRTC's own parsing rules here would add attack surface without adding
 * safety. What it does guarantee is that the blob is a bounded string of the
 * declared type, so a malformed payload fails here instead of crashing a
 * handler or being forwarded as an unbounded allocation.
 */

import { z } from 'zod';
import {
  CLIENT_ID_REGEX,
  MAX_CANDIDATE_BYTES,
  MAX_SDP_BYTES,
  MAX_SDP_MID_BYTES,
  MAX_UFRAG_BYTES,
  PROTOCOL_VERSION,
  ROOM_ID_REGEX,
} from '../../../shared/protocol.js';

const roomIdSchema = z
  .string()
  .regex(ROOM_ID_REGEX, 'room ID must be 6 characters from the room alphabet');

const clientIdSchema = z
  .string()
  .regex(CLIENT_ID_REGEX, 'client ID must be 32 lowercase hex characters');

/**
 * Deliberately not pinned to PROTOCOL_VERSION here.
 *
 * A wrong-but-well-formed version is a stale client, not a malformed message,
 * and the two deserve different answers: the handler's UNSUPPORTED_PROTOCOL
 * tells the user to reload, whereas rejecting it at the schema would report
 * "malformed message" and leave them with nothing to act on. The bound is
 * still here so the field cannot be junk.
 */
const protocolSchema = z.number().int().min(0).max(1_000_000).optional();

const sessionDescriptionSchema = z
  .object({
    type: z.enum(['offer', 'answer']),
    sdp: z.string().min(1).max(MAX_SDP_BYTES),
  })
  .strict();

const iceCandidateSchema = z
  .object({
    // An empty candidate string is legal: it is the end-of-candidates marker.
    candidate: z.string().max(MAX_CANDIDATE_BYTES),
    sdpMid: z.string().max(MAX_SDP_MID_BYTES).nullable(),
    sdpMLineIndex: z.number().int().min(0).max(255).nullable(),
    usernameFragment: z.string().max(MAX_UFRAG_BYTES).nullable().optional(),
  })
  .strict();

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('create-room'), clientId: clientIdSchema, protocol: protocolSchema }).strict(),
  z
    .object({
      type: z.literal('join-room'),
      roomId: roomIdSchema,
      clientId: clientIdSchema,
      protocol: protocolSchema,
    })
    .strict(),
  z.object({ type: z.literal('leave-room') }).strict(),
  z.object({ type: z.literal('offer'), description: sessionDescriptionSchema }).strict(),
  z.object({ type: z.literal('answer'), description: sessionDescriptionSchema }).strict(),
  z
    .object({
      type: z.literal('ice-candidate'),
      candidate: iceCandidateSchema.nullable(),
    })
    .strict(),
  z.object({ type: z.literal('ping'), t: z.number().finite() }).strict(),
]);

export type ValidatedClientMessage = z.infer<typeof clientMessageSchema>;

export interface ParseSuccess {
  ok: true;
  message: ValidatedClientMessage;
}

export interface ParseFailure {
  ok: false;
  /** Safe to log; never sent verbatim to the client. */
  reason: string;
}

/**
 * Decode a raw frame. Every failure path returns a value — this function does
 * not throw, so a hostile payload can never take the connection handler down.
 */
export function parseClientMessage(raw: string): ParseSuccess | ParseFailure {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'payload is not valid JSON' };
  }

  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
    return { ok: false, reason: 'payload is not a JSON object' };
  }

  const result = clientMessageSchema.safeParse(decoded);
  if (!result.success) {
    const first = result.error.issues[0];
    const where = first?.path.join('.') || '(root)';
    return { ok: false, reason: `${where}: ${first?.message ?? 'failed validation'}` };
  }

  return { ok: true, message: result.data };
}

/**
 * Reject a protocol version we do not speak. Absent means "legacy default",
 * which is the current version — the field is optional so the very first
 * release can add it without a flag day.
 */
export function isSupportedProtocol(version: number | undefined): boolean {
  return version === undefined || version === PROTOCOL_VERSION;
}
