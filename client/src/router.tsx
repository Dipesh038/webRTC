/**
 * A ~50-line History API router.
 *
 * The app has two routes — the landing page and /room/:id — and all navigation
 * is programmatic (create, join, hang up). A routing library would be more
 * machinery than the problem has, so this is the whole thing: read the path,
 * listen for popstate, expose a navigate function.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { isValidRoomId, normalizeRoomId } from '@shared/protocol';

export type Route = { name: 'home' } | { name: 'room'; roomId: string } | { name: 'not-found' };

function parse(pathname: string): Route {
  if (pathname === '/' || pathname === '') return { name: 'home' };

  const match = /^\/room\/([^/]+)\/?$/.exec(pathname);
  if (match?.[1]) {
    // Normalise before validating so a lowercase or hyphenated link still
    // resolves; anything that survives normalisation but fails validation is a
    // genuinely bad link.
    const roomId = normalizeRoomId(decodeURIComponent(match[1]));
    if (isValidRoomId(roomId)) return { name: 'room', roomId };
    return { name: 'not-found' };
  }

  return { name: 'not-found' };
}

export function useRouter() {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    if (to === window.location.pathname) return;
    if (options?.replace) window.history.replaceState({}, '', to);
    else window.history.pushState({}, '', to);
    setPathname(to);
  }, []);

  const route = useMemo(() => parse(pathname), [pathname]);

  return { route, navigate, pathname };
}

export function roomPath(roomId: string): string {
  return `/room/${roomId}`;
}

/** Absolute invite URL for the current deployment. */
export function roomUrl(roomId: string): string {
  return `${window.location.origin}${roomPath(roomId)}`;
}
