import { useCallback, useEffect, useRef, useState } from 'react';
import { useFullscreen } from '../hooks/useFullscreen';
import { useZoomPan } from '../hooks/useZoomPan';
import {
  CameraOffIcon,
  FullscreenExitIcon,
  FullscreenIcon,
  MicOffIcon,
  ResetIcon,
  ScreenShareIcon,
  SpeakerIcon,
  SpeakerOffIcon,
  UserIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './Icons';

/**
 * One video surface plus its overlay.
 *
 * Several details here are load-bearing rather than cosmetic:
 *
 *  - `srcObject` is assigned imperatively. React cannot set it via a prop; it
 *    is a MediaStream, not a URL.
 *  - The local tile is always `muted`. Without it you hear yourself with the
 *    round-trip delay, and worse, feed your own speakers back into your mic.
 *  - `playsInline` keeps iOS Safari from hijacking the video into fullscreen.
 *  - Autoplay is handled explicitly. Browsers block autoplay of media *with
 *    audio* until the page has user activation, so someone who opens an invite
 *    link and touches nothing can end up with a frozen, silent remote tile.
 *    Swallowing that rejection would leave them with no idea why. Instead the
 *    tile detects it and offers a click target, which supplies the gesture the
 *    browser is asking for.
 */

interface VideoTileProps {
  stream: MediaStream | null;
  label: string;
  muted: boolean;
  mirrored?: boolean;
  /** Whether a live video track is expected. Drives the placeholder. */
  hasVideo: boolean;
  hasAudio: boolean;
  /** Screen captures are letterboxed rather than cropped, and never mirrored. */
  isScreen?: boolean;
  /** Shows a speaker badge when a screen share is carrying audio. */
  hasScreenAudio?: boolean;
  /** Bumped by the parent when tracks change, forcing a srcObject re-sync. */
  revision?: number;
  placeholder?: string;
  isLocal?: boolean;
}

export function VideoTile({
  stream,
  label,
  muted,
  mirrored = false,
  hasVideo,
  hasAudio,
  isScreen = false,
  hasScreenAudio = false,
  revision = 0,
  placeholder,
  isLocal = false,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const fullscreen = useFullscreen(frameRef, videoRef);
  // Zoom is confined to full screen: intercepting pinch on an inline tile
  // would break the browser's own page zoom, which people rely on.
  const zoom = useZoomPan(frameRef, fullscreen.isFullscreen);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);

  const attemptPlay = useCallback(() => {
    const element = videoRef.current;
    if (!element || !element.srcObject) return;

    const attempt = element.play();
    if (!attempt || typeof attempt.then !== 'function') return;

    attempt.then(
      () => setPlaybackBlocked(false),
      (error: unknown) => {
        // NotAllowedError here means the autoplay policy, not a permission the
        // user can grant in a dialog — it needs a gesture on this page.
        //
        // The `paused` re-check matters: the `autoplay` attribute and this
        // explicit call race, and a rejected promise alongside an element that
        // is in fact playing must not put a click target over working video.
        const blocked = error instanceof DOMException && error.name === 'NotAllowedError';
        setPlaybackBlocked(blocked && element.paused);
      },
    );
  }, []);

  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;

    if (element.srcObject !== stream) {
      element.srcObject = stream;
    }
    if (stream) attemptPlay();
  }, [stream, revision, attemptPlay]);

  // A remote MediaStream is mutated in place as tracks arrive, so the effect
  // above will not re-run when video actually starts. These events will fire.
  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;

    const clearPrompt = () => setPlaybackBlocked(false);

    element.addEventListener('loadedmetadata', attemptPlay);
    element.addEventListener('canplay', attemptPlay);
    // If playback starts by any route — including the autoplay attribute
    // winning the race — the prompt is stale and must go.
    element.addEventListener('play', clearPrompt);
    element.addEventListener('playing', clearPrompt);

    return () => {
      element.removeEventListener('loadedmetadata', attemptPlay);
      element.removeEventListener('canplay', attemptPlay);
      element.removeEventListener('play', clearPrompt);
      element.removeEventListener('playing', clearPrompt);
    };
  }, [attemptPlay]);

  const showPlayPrompt = playbackBlocked && hasVideo;

  return (
    <figure className={`video-tile${isLocal ? ' video-tile--local' : ''}`}>
      <div
        className={`video-tile__frame${zoom.enabled ? ' video-tile__frame--zoomable' : ''}${
          zoom.isZoomed ? ' is-zoomed' : ''
        }`}
        ref={frameRef}
        {...(zoom.enabled ? zoom.handlers : {})}
      >
        <div
          className="video-tile__viewport"
          style={zoom.enabled ? { transform: zoom.transform } : undefined}
        >
          <video
            ref={videoRef}
            className={`video-tile__video${mirrored && !isScreen ? ' video-tile__video--mirrored' : ''}${
              isScreen ? ' video-tile__video--contain' : ''
            }${hasVideo ? '' : ' video-tile__video--hidden'}`}
            autoPlay
            playsInline
            muted={muted}
          />
        </div>

        {!hasVideo && (
          <div className="video-tile__placeholder">
            <span className="video-tile__avatar" aria-hidden="true">
              <UserIcon size={30} />
            </span>
            <span className="video-tile__placeholder-text">{placeholder ?? 'Camera off'}</span>
          </div>
        )}

        {showPlayPrompt && (
          <button type="button" className="video-tile__unblock" onClick={attemptPlay}>
            <span className="video-tile__unblock-icon" aria-hidden="true">
              ▶
            </span>
            <span>Click to start playback</span>
            <span className="video-tile__unblock-hint">Your browser paused autoplay until you interact.</span>
          </button>
        )}

        {fullscreen.supported && (
          <button
            type="button"
            className="video-tile__fullscreen"
            onClick={fullscreen.toggle}
            aria-label={fullscreen.isFullscreen ? 'Exit full screen' : 'Full screen'}
            title={fullscreen.isFullscreen ? 'Exit full screen' : 'Full screen'}
          >
            {fullscreen.isFullscreen ? <FullscreenExitIcon size={17} /> : <FullscreenIcon size={17} />}
          </button>
        )}

        {zoom.enabled && hasVideo && (
          <div className="video-tile__zoom" role="group" aria-label="Zoom">
            <button
              type="button"
              onClick={zoom.zoomOut}
              disabled={!zoom.canZoomOut}
              aria-label="Zoom out"
              title="Zoom out (−)"
            >
              <ZoomOutIcon size={17} />
            </button>
            <span className="video-tile__zoom-level" aria-live="polite">
              {Math.round(zoom.scale * 100)}%
            </span>
            <button
              type="button"
              onClick={zoom.zoomIn}
              disabled={!zoom.canZoomIn}
              aria-label="Zoom in"
              title="Zoom in (+)"
            >
              <ZoomInIcon size={17} />
            </button>
            <button
              type="button"
              onClick={zoom.reset}
              disabled={!zoom.isZoomed}
              aria-label="Reset zoom"
              title="Reset zoom (0)"
            >
              <ResetIcon size={17} />
            </button>
          </div>
        )}

        <div className="video-tile__badges">
          {isScreen && hasVideo && (
            <span className="video-tile__badge video-tile__badge--screen" title="Sharing a screen">
              <ScreenShareIcon size={14} />
              <span className="sr-only">Sharing a screen</span>
            </span>
          )}
          {isScreen && hasVideo && (
            <span
              className={`video-tile__badge${hasScreenAudio ? ' video-tile__badge--screen' : ''}`}
              title={hasScreenAudio ? 'Sharing screen audio' : 'Screen audio muted or not shared'}
            >
              {hasScreenAudio ? <SpeakerIcon size={14} /> : <SpeakerOffIcon size={14} />}
              <span className="sr-only">
                {hasScreenAudio ? 'Sharing screen audio' : 'Screen audio not shared'}
              </span>
            </span>
          )}
          {!hasAudio && (
            <span className="video-tile__badge video-tile__badge--muted" title="Microphone off">
              <MicOffIcon size={14} />
              <span className="sr-only">Microphone off</span>
            </span>
          )}
          {!hasVideo && (
            <span className="video-tile__badge" title="Camera off">
              <CameraOffIcon size={14} />
              <span className="sr-only">Camera off</span>
            </span>
          )}
        </div>
      </div>
      <figcaption className="video-tile__label">{label}</figcaption>
    </figure>
  );
}
