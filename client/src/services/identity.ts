/**
 * Per-tab client identity.
 *
 * Stored in sessionStorage, which has exactly the lifetime we want: it is
 * scoped to a single tab (so two tabs are genuinely two participants, which is
 * what makes local testing work) and it survives a page refresh (so the server
 * recognises a returning client and hands back its room slot instead of
 * treating it as a stranger and reporting the room full).
 *
 * This is an opaque handle, not a credential. It confers nothing beyond the
 * ability to reclaim a slot whose socket has already died — see
 * RoomManager.join for the guard that makes that safe.
 */

const STORAGE_KEY = 'webrtc-p2p:client-id';

function generateClientId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

let cached: string | null = null;

export function getClientId(): string {
  if (cached) return cached;

  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored && /^[0-9a-f]{32}$/.test(stored)) {
      cached = stored;
      return stored;
    }
  } catch {
    // Storage can throw in private browsing or with cookies blocked. A fresh
    // per-load identity still works; only refresh-recovery is lost.
  }

  const created = generateClientId();
  cached = created;
  try {
    sessionStorage.setItem(STORAGE_KEY, created);
  } catch {
    /* non-fatal, see above */
  }
  return created;
}
