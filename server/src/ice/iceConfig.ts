/**
 * Builds the ICE server list the browser feeds to `new RTCPeerConnection()`.
 *
 * This lives on the server for one reason: TURN credentials must never be
 * compiled into the frontend bundle. A bundle is public. Anything in it is
 * public. So the browser asks for a configuration at request time and the
 * server decides what it is allowed to have.
 *
 * Two credential modes are supported:
 *
 *  - Static (TURN_USERNAME / TURN_PASSWORD). Simple, but the same long-term
 *    credential is handed to every visitor and never expires on its own.
 *
 *  - Ephemeral (TURN_SECRET). This is coturn's `use-auth-secret` REST scheme,
 *    described in draft-uberti-behave-turn-rest. The server mints
 *
 *      username   = "<unix-expiry>:<opaque-id>"
 *      credential = base64(HMAC-SHA1(secret, username))
 *
 *    The TURN server recomputes that HMAC with the same shared secret, so no
 *    per-user database is needed and a leaked credential dies at its expiry.
 *    The shared secret itself never leaves this process.
 */

import { createHmac, randomBytes } from 'node:crypto';
import type { IceConfigResponse, IceServerConfig } from '../../../shared/protocol.js';
import type { AppConfig } from '../config.js';

/** Mint a coturn REST-style ephemeral credential pair. */
export function mintTurnCredential(
  secret: string,
  ttlSeconds: number,
  label = randomBytes(6).toString('hex'),
  now: number = Date.now(),
): { username: string; credential: string; expiresAt: number } {
  const expiresAt = Math.floor(now / 1000) + ttlSeconds;
  const username = `${expiresAt}:${label}`;
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential, expiresAt };
}

export function buildIceConfig(config: AppConfig, now: number = Date.now()): IceConfigResponse {
  const iceServers: IceServerConfig[] = [];

  // STUN first. It costs one small round trip and resolves the majority of
  // NAT situations without any relay.
  if (config.stunServers.length > 0) {
    iceServers.push({ urls: [...config.stunServers] });
  }

  const { turn } = config;
  let ttl: number | null = null;

  if (turn.urls.length > 0) {
    if (turn.secret) {
      const minted = mintTurnCredential(turn.secret, turn.ttlSeconds, randomBytes(6).toString('hex'), now);
      iceServers.push({
        urls: [...turn.urls],
        username: minted.username,
        credential: minted.credential,
      });
      ttl = turn.ttlSeconds;
    } else if (turn.username && turn.password) {
      iceServers.push({
        urls: [...turn.urls],
        username: turn.username,
        credential: turn.password,
      });
      // Static credentials have no server-known expiry.
      ttl = null;
    }
  }

  return {
    iceServers,
    ttl,
    turnConfigured: turn.urls.length > 0,
    forceRelay: config.forceTurnRelay,
  };
}
