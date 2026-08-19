import { useCallback, useEffect, useState, type RefObject } from 'react';

/**
 * Fullscreen for a video tile, including on phones.
 *
 * Mobile is the reason this hook is more than two lines. iOS Safari on iPhone
 * does not implement the Fullscreen API for arbitrary elements at all —
 * `document.fullscreenEnabled` is false and `requestFullscreen` is missing — so
 * the standard path silently does nothing there. What iOS *does* support is
 * `HTMLVideoElement.webkitEnterFullscreen()`, which hands the stream to the
 * native iOS video player.
 *
 * So there are three routes, tried in order:
 *   1. `requestFullscreen()` on the tile — keeps our overlays and badges.
 *   2. `webkitRequestFullscreen()` — older Safari and some Android browsers.
 *   3. `webkitEnterFullscreen()` on the <video> itself — the iPhone path. This
 *      one replaces the page with the native player, so our overlays are gone
 *      while it is active, which is why it is last.
 *
 * Exiting is handled symmetrically, and the button state follows the browser's
 * own events so pressing Escape or swiping the native player away keeps the UI
 * honest.
 */

/** Vendor-prefixed members that TypeScript's DOM lib does not declare. */
interface WebkitElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface WebkitVideoElement extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitSupportsFullscreen?: boolean;
  webkitDisplayingFullscreen?: boolean;
}

interface WebkitDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

export interface FullscreenControls {
  /** Whether any fullscreen route exists in this browser. */
  supported: boolean;
  isFullscreen: boolean;
  toggle: () => void;
}

export function useFullscreen(
  containerRef: RefObject<HTMLElement | null>,
  videoRef: RefObject<HTMLVideoElement | null>,
): FullscreenControls {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [supported, setSupported] = useState(false);

  // Support is re-checked after mount because the iOS-only path depends on the
  // <video> element existing, and on some versions only reports true once the
  // element has metadata.
  useEffect(() => {
    const container = containerRef.current as WebkitElement | null;
    const video = videoRef.current as WebkitVideoElement | null;

    const check = () =>
      setSupported(
        Boolean(
          (document.fullscreenEnabled && container?.requestFullscreen) ||
            container?.webkitRequestFullscreen ||
            video?.webkitEnterFullscreen,
        ),
      );

    check();
    video?.addEventListener('loadedmetadata', check);
    return () => video?.removeEventListener('loadedmetadata', check);
  }, [containerRef, videoRef]);

  // Follow the browser rather than assuming our own calls succeeded: Escape,
  // the native player's Done button and OS gestures all exit without asking us.
  useEffect(() => {
    const container = containerRef.current;
    const video = videoRef.current as WebkitVideoElement | null;

    const syncFromDocument = () => {
      const doc = document as WebkitDocument;
      const active = document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
      setIsFullscreen(active !== null && (active === container || container?.contains(active) === true));
    };
    const enterNative = () => setIsFullscreen(true);
    const exitNative = () => setIsFullscreen(false);

    document.addEventListener('fullscreenchange', syncFromDocument);
    document.addEventListener('webkitfullscreenchange', syncFromDocument);
    video?.addEventListener('webkitbeginfullscreen', enterNative);
    video?.addEventListener('webkitendfullscreen', exitNative);

    return () => {
      document.removeEventListener('fullscreenchange', syncFromDocument);
      document.removeEventListener('webkitfullscreenchange', syncFromDocument);
      video?.removeEventListener('webkitbeginfullscreen', enterNative);
      video?.removeEventListener('webkitendfullscreen', exitNative);
    };
  }, [containerRef, videoRef]);

  const toggle = useCallback(() => {
    const container = containerRef.current as WebkitElement | null;
    const video = videoRef.current as WebkitVideoElement | null;
    const doc = document as WebkitDocument;
    const active = document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;

    // --- Exit ---------------------------------------------------------------
    if (active) {
      void (document.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
      return;
    }
    if (video?.webkitDisplayingFullscreen) {
      video.webkitExitFullscreen?.();
      return;
    }

    // --- Enter --------------------------------------------------------------
    if (container?.requestFullscreen && document.fullscreenEnabled) {
      // A rejection here is not worth surfacing — the user simply stays put.
      container.requestFullscreen().catch(() => setIsFullscreen(false));
      return;
    }
    if (container?.webkitRequestFullscreen) {
      void container.webkitRequestFullscreen();
      return;
    }
    // iPhone: hand off to the native player.
    video?.webkitEnterFullscreen?.();
  }, [containerRef, videoRef]);

  return { supported, isFullscreen, toggle };
}
