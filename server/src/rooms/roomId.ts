/**
 * Room ID minting.
 *
 * IDs are drawn from a CSPRNG with rejection sampling so every symbol in the
 * alphabet is equally likely — `randomBytes % 30` would quietly bias the first
 * two symbols, and biased IDs are easier to guess.
 */

import { randomBytes } from 'node:crypto';
import { ROOM_ID_ALPHABET, ROOM_ID_LENGTH } from '../../../shared/protocol.js';

const ALPHABET_SIZE = ROOM_ID_ALPHABET.length;
/** Largest multiple of ALPHABET_SIZE that fits in a byte; values above are rejected. */
const ACCEPT_LIMIT = Math.floor(256 / ALPHABET_SIZE) * ALPHABET_SIZE;

export function generateRoomId(): string {
  let out = '';
  while (out.length < ROOM_ID_LENGTH) {
    // Over-read so the common case needs a single syscall.
    const bytes = randomBytes(ROOM_ID_LENGTH * 2);
    for (const byte of bytes) {
      if (byte >= ACCEPT_LIMIT) continue;
      out += ROOM_ID_ALPHABET[byte % ALPHABET_SIZE];
      if (out.length === ROOM_ID_LENGTH) break;
    }
  }
  return out;
}

/**
 * Mint an ID that is not already taken. Collisions are vanishingly unlikely at
 * any sane occupancy, but "unlikely" is not "impossible" and a collision would
 * drop a stranger into someone else's call.
 */
export function generateUniqueRoomId(isTaken: (id: string) => boolean, maxAttempts = 12): string | null {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = generateRoomId();
    if (!isTaken(candidate)) return candidate;
  }
  return null;
}
