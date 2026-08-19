/**
 * Runtime environment resolution and browser capability checks.
 */

/**
 * Where the signaling WebSocket lives.
 *
 * Default: same origin as the page, upgraded to wss:// when the page is https.
 * That single rule covers local dev (Vite proxies /ws to the Node server) and
 * a normal single-origin production deployment, so neither needs configuring.
 *
 * VITE_SIGNALING_URL overrides it for split-origin deployments.
 */
export function resolveSignalingUrl(): string {
  const configured = import.meta.env.VITE_SIGNALING_URL?.trim();
  if (configured) return configured;

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

/** Base for /api requests. Derived from the signaling URL so the two agree. */
export function resolveApiBase(): string {
  const configured = import.meta.env.VITE_SIGNALING_URL?.trim();
  if (!configured) return '';
  try {
    const url = new URL(configured);
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    url.pathname = '';
    url.search = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

export interface BrowserSupport {
  supported: boolean;
  /** Human-readable reason, when unsupported. */
  reason?: string;
  /** getUserMedia specifically — absent on http:// origins even in modern browsers. */
  mediaAvailable: boolean;
  secureContext: boolean;
}

/**
 * Feature-detect rather than sniff the user agent.
 *
 * The secure-context check is the one that surprises people: getUserMedia is
 * gated on HTTPS (localhost excepted), so opening the app over http:// on a
 * LAN IP gives a browser that supports WebRTC but no camera access at all.
 */
export function checkBrowserSupport(): BrowserSupport {
  const secureContext = window.isSecureContext === true;

  if (typeof RTCPeerConnection === 'undefined') {
    return {
      supported: false,
      reason: 'This browser does not support WebRTC (RTCPeerConnection is unavailable).',
      mediaAvailable: false,
      secureContext,
    };
  }

  if (typeof WebSocket === 'undefined') {
    return {
      supported: false,
      reason: 'This browser does not support WebSocket, which is required for signaling.',
      mediaAvailable: false,
      secureContext,
    };
  }

  const mediaAvailable =
    typeof navigator.mediaDevices !== 'undefined' &&
    typeof navigator.mediaDevices.getUserMedia === 'function';

  return { supported: true, mediaAvailable, secureContext };
}
