import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/**
 * Pinch-to-zoom and pan for a video tile.
 *
 * This exists mainly for shared screens on a phone: someone presenting an IDE
 * or a spreadsheet is illegible on a 6-inch display, and "go full screen" only
 * gets you so far. Being able to pinch into a corner is the difference between
 * a usable share and a decorative one.
 *
 * Implementation notes:
 *
 *  - Pointer Events, not touch events. One code path covers finger, mouse,
 *    pen and trackpad instead of three.
 *  - Zoom is anchored to a focal point — the midpoint between two fingers, or
 *    the cursor. Scaling about the centre instead feels broken the moment you
 *    are trying to look at a corner.
 *  - Panning is clamped so the content cannot be dragged off into empty space.
 *  - It is only active while `enabled` (i.e. in full screen). Outside of that,
 *    swallowing pinch gestures would break the browser's own page zoom, which
 *    users rely on.
 */

const MIN_SCALE = 1;
const MAX_SCALE = 6;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP_PX = 24;

interface Point {
  x: number;
  y: number;
}

export interface ZoomPan {
  enabled: boolean;
  scale: number;
  /** Ready-made CSS transform for the zoom wrapper. */
  transform: string;
  isZoomed: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
  /** Spread onto the element that should receive the gestures. */
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  };
}

export function useZoomPan(containerRef: RefObject<HTMLElement | null>, enabled: boolean): ZoomPan {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });

  // Live values for the gesture maths, so a fast pinch is not throttled by
  // React's render cycle.
  const scaleRef = useRef(1);
  const offsetRef = useRef<Point>({ x: 0, y: 0 });
  const pointersRef = useRef(new Map<number, Point>());
  const pinchRef = useRef<{ distance: number; scale: number } | null>(null);
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null);

  const commit = useCallback((nextScale: number, nextOffset: Point) => {
    scaleRef.current = nextScale;
    offsetRef.current = nextOffset;
    setScale(nextScale);
    setOffset(nextOffset);
  }, []);

  /**
   * Keep the visible content covering the container.
   *
   * At scale s the content overhangs by (s-1)/2 of the box on each side, so
   * that is exactly how far it may be moved before a gap appears.
   */
  const clampOffset = useCallback(
    (candidate: Point, forScale: number): Point => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return candidate;
      const maxX = (rect.width * (forScale - 1)) / 2;
      const maxY = (rect.height * (forScale - 1)) / 2;
      return {
        x: Math.min(maxX, Math.max(-maxX, candidate.x)),
        y: Math.min(maxY, Math.max(-maxY, candidate.y)),
      };
    },
    [containerRef],
  );

  /**
   * Apply a new scale while holding `focal` (in container coordinates,
   * relative to its centre) visually fixed.
   *
   * The content point under the focal point is c = (focal - offset) / scale.
   * Keeping it under the same place after scaling gives the offset below.
   */
  const zoomAbout = useCallback(
    (nextScaleRaw: number, focal: Point) => {
      const current = scaleRef.current;
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScaleRaw));
      if (next === current) return;

      const currentOffset = offsetRef.current;
      const ratio = next / current;
      const candidate: Point = {
        x: focal.x - (focal.x - currentOffset.x) * ratio,
        y: focal.y - (focal.y - currentOffset.y) * ratio,
      };

      // Snapping fully back to 1 avoids a sliver of drift left over from
      // repeated float maths.
      commit(next, next === MIN_SCALE ? { x: 0, y: 0 } : clampOffset(candidate, next));
    },
    [clampOffset, commit],
  );

  /** Convert a client point into container coordinates relative to the centre. */
  const toLocal = useCallback(
    (clientX: number, clientY: number): Point => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
    },
    [containerRef],
  );

  const reset = useCallback(() => commit(1, { x: 0, y: 0 }), [commit]);

  // Leaving full screen must not strand the user at 4x on a tiny tile.
  useEffect(() => {
    if (!enabled) reset();
  }, [enabled, reset]);

  const zoomIn = useCallback(() => zoomAbout(scaleRef.current * 1.5, { x: 0, y: 0 }), [zoomAbout]);
  const zoomOut = useCallback(() => zoomAbout(scaleRef.current / 1.5, { x: 0, y: 0 }), [zoomAbout]);

  // --- Wheel / trackpad ------------------------------------------------------
  useEffect(() => {
    const element = containerRef.current;
    if (!element || !enabled) return;

    const onWheel = (event: WheelEvent) => {
      // Non-passive so the page behind full screen cannot scroll away.
      event.preventDefault();
      const factor = Math.exp(-event.deltaY / 320);
      zoomAbout(scaleRef.current * factor, toLocal(event.clientX, event.clientY));
    };

    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [containerRef, enabled, zoomAbout, toLocal]);

  // --- Keyboard --------------------------------------------------------------
  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') return;

      const step = 40;
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        zoomIn();
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        zoomOut();
      } else if (event.key === '0') {
        event.preventDefault();
        reset();
      } else if (scaleRef.current > 1 && event.key.startsWith('Arrow')) {
        event.preventDefault();
        const delta =
          event.key === 'ArrowLeft'
            ? { x: step, y: 0 }
            : event.key === 'ArrowRight'
              ? { x: -step, y: 0 }
              : event.key === 'ArrowUp'
                ? { x: 0, y: step }
                : { x: 0, y: -step };
        const next = { x: offsetRef.current.x + delta.x, y: offsetRef.current.y + delta.y };
        commit(scaleRef.current, clampOffset(next, scaleRef.current));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, zoomIn, zoomOut, reset, clampOffset, commit]);

  // --- Pointer gestures ------------------------------------------------------
  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled) return;
      // Ignore presses that start on a control.
      //
      // This is load-bearing, not defensive: the zoom and full-screen buttons
      // live inside the gesture surface, and `setPointerCapture` on the frame
      // retargets subsequent events to it — which swallows the button's own
      // click entirely. Bailing out here keeps the controls clickable and
      // stops button taps being counted as double-taps.
      if ((event.target as HTMLElement | null)?.closest('button')) return;

      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      // Capture so a finger that slides off the element still drives the gesture.
      event.currentTarget.setPointerCapture?.(event.pointerId);

      if (pointersRef.current.size === 2) {
        const [a, b] = [...pointersRef.current.values()];
        if (a && b) pinchRef.current = { distance: distance(a, b), scale: scaleRef.current };
      }
    },
    [enabled],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled) return;
      const pointers = pointersRef.current;
      const previous = pointers.get(event.pointerId);
      if (!previous) return;

      const current = { x: event.clientX, y: event.clientY };
      pointers.set(event.pointerId, current);

      // Two fingers: pinch.
      if (pointers.size === 2 && pinchRef.current) {
        const [a, b] = [...pointers.values()];
        if (!a || !b) return;
        const spread = distance(a, b);
        if (pinchRef.current.distance > 0) {
          const midpoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          zoomAbout(
            (pinchRef.current.scale * spread) / pinchRef.current.distance,
            toLocal(midpoint.x, midpoint.y),
          );
        }
        return;
      }

      // One finger: pan, but only when there is something to pan.
      if (pointers.size === 1 && scaleRef.current > 1) {
        const next = {
          x: offsetRef.current.x + (current.x - previous.x),
          y: offsetRef.current.y + (current.y - previous.y),
        };
        commit(scaleRef.current, clampOffset(next, scaleRef.current));
      }
    },
    [enabled, zoomAbout, toLocal, clampOffset, commit],
  );

  const endPointer = useCallback(
    (event: ReactPointerEvent<HTMLElement>, wasCancelled: boolean) => {
      const pointers = pointersRef.current;
      const start = pointers.get(event.pointerId);
      pointers.delete(event.pointerId);
      if (pointers.size < 2) pinchRef.current = null;
      if (!enabled || wasCancelled || !start) return;

      // Double-tap / double-click toggles between fit and a useful zoom, at
      // the point tapped. Discoverable without knowing the pinch gesture.
      const now = Date.now();
      const previous = lastTapRef.current;
      const isRepeat =
        previous !== null &&
        now - previous.t < DOUBLE_TAP_MS &&
        Math.abs(previous.x - event.clientX) < DOUBLE_TAP_SLOP_PX &&
        Math.abs(previous.y - event.clientY) < DOUBLE_TAP_SLOP_PX;

      if (isRepeat) {
        lastTapRef.current = null;
        if (scaleRef.current > 1.05) reset();
        else zoomAbout(DOUBLE_TAP_SCALE, toLocal(event.clientX, event.clientY));
        return;
      }

      lastTapRef.current = { t: now, x: event.clientX, y: event.clientY };
    },
    [enabled, reset, zoomAbout, toLocal],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => endPointer(event, false),
    [endPointer],
  );
  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => endPointer(event, true),
    [endPointer],
  );

  const handlers = useMemo(
    () => ({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel }),
    [onPointerDown, onPointerMove, onPointerUp, onPointerCancel],
  );

  return {
    enabled,
    scale,
    transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
    isZoomed: scale > 1.01,
    canZoomIn: scale < MAX_SCALE - 0.01,
    canZoomOut: scale > MIN_SCALE + 0.01,
    zoomIn,
    zoomOut,
    reset,
    handlers,
  };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
