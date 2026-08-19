/**
 * Fetches the ICE server list from the signaling server.
 *
 * The browser never hard-codes TURN credentials. It asks for them, gets a
 * short-lived set (when the deployment uses TURN_SECRET), and uses them for
 * the lifetime of the RTCPeerConnection.
 *
 * If the fetch fails we fall back to a public STUN server rather than refusing
 * to start. A STUN-only connection works on most home networks; failing closed
 * here would turn a transient API hiccup into "the app is broken".
 */

import type { IceConfigResponse } from '@shared/protocol';
import { resolveApiBase } from './env';
import { createLogger, describeError } from './logger';

const log = createLogger('ice');

const FALLBACK: IceConfigResponse = {
  iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
  ttl: null,
  turnConfigured: false,
  forceRelay: false,
};

export interface ResolvedIceConfig {
  rtcConfig: RTCConfiguration;
  turnConfigured: boolean;
  forceRelay: boolean;
  /** True when the server could not be reached and FALLBACK was used. */
  degraded: boolean;
}

export async function fetchIceConfig(signal?: AbortSignal): Promise<ResolvedIceConfig> {
  const url = `${resolveApiBase()}/api/ice-config`;

  try {
    const response = await fetch(url, {
      signal: signal ?? null,
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const payload = (await response.json()) as unknown;
    const parsed = normalize(payload);

    log.info(
      `ICE config loaded: ${parsed.iceServers.length} server entr${parsed.iceServers.length === 1 ? 'y' : 'ies'}` +
        `, TURN ${parsed.turnConfigured ? 'available' : 'not configured'}`,
    );

    return {
      rtcConfig: toRtcConfiguration(parsed),
      turnConfigured: parsed.turnConfigured,
      forceRelay: parsed.forceRelay,
      degraded: false,
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    log.warn(`could not load ICE config (${describeError(error)}); falling back to public STUN`);
    return {
      rtcConfig: toRtcConfiguration(FALLBACK),
      turnConfigured: false,
      forceRelay: false,
      degraded: true,
    };
  }
}

/** Defensive parse — the response is trusted, but a shape change should degrade, not crash. */
function normalize(payload: unknown): IceConfigResponse {
  if (typeof payload !== 'object' || payload === null) return FALLBACK;
  const raw = payload as Partial<IceConfigResponse>;
  if (!Array.isArray(raw.iceServers) || raw.iceServers.length === 0) return FALLBACK;

  const iceServers = raw.iceServers
    .filter((entry) => entry && Array.isArray(entry.urls) && entry.urls.length > 0)
    .map((entry) => ({
      urls: entry.urls.filter((url) => typeof url === 'string'),
      ...(typeof entry.username === 'string' ? { username: entry.username } : {}),
      ...(typeof entry.credential === 'string' ? { credential: entry.credential } : {}),
    }));

  if (iceServers.length === 0) return FALLBACK;

  return {
    iceServers,
    ttl: typeof raw.ttl === 'number' ? raw.ttl : null,
    turnConfigured: raw.turnConfigured === true,
    forceRelay: raw.forceRelay === true,
  };
}

function toRtcConfiguration(config: IceConfigResponse): RTCConfiguration {
  return {
    iceServers: config.iceServers,
    // 'all' lets ICE try host and server-reflexive candidates first and only
    // fall back to relay if those fail — that is what keeps calls peer-to-peer.
    // 'relay' is the FORCE_TURN_RELAY debug path.
    iceTransportPolicy: config.forceRelay ? 'relay' : 'all',
    // Bundling all media on one transport and multiplexing RTCP onto it means
    // one ICE negotiation and one port instead of several. Every modern
    // browser supports this; it materially speeds up connection setup.
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
    // A small pool lets the browser gather candidates before the offer is
    // created, shaving a round trip off setup.
    iceCandidatePoolSize: 2,
  };
}

/** Redact credentials before an ICE config is shown in the debug panel. */
export function describeIceServers(config: RTCConfiguration): string[] {
  return (config.iceServers ?? []).flatMap((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.map((url) => (server.username ? `${url} (authenticated)` : `${url}`));
  });
}
