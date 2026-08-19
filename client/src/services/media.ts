/**
 * getUserMedia wrappers.
 *
 * Audio and video are requested separately and on demand. That is a deliberate
 * choice: a combined `{ audio: true, video: true }` request fails as a unit, so
 * a user with a broken webcam loses their microphone too, and a single denial
 * gives no clue which device was the problem. Asking per-device means the
 * failure is specific and the recovery advice can be, too.
 */

import type { MediaErrorCode } from '../types';
import { createLogger, describeError } from './logger';

const log = createLogger('media');

/** 720p is a request, not a demand — `ideal` lets the browser negotiate down. */
const VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 },
  facingMode: 'user',
};

const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export class MediaAccessError extends Error {
  constructor(
    readonly code: MediaErrorCode,
    message: string,
    readonly detail: string,
  ) {
    super(message);
    this.name = 'MediaAccessError';
  }
}

/**
 * Translate a getUserMedia rejection into something a person can act on.
 *
 * The DOMException names are standardised; the advice attached to each is what
 * turns "NotReadableError" into "close Zoom and try again".
 */
function toMediaError(error: unknown, kind: 'camera' | 'microphone'): MediaAccessError {
  const detail = describeError(error);
  const name = error instanceof DOMException ? error.name : '';

  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new MediaAccessError(
        'PERMISSION_DENIED',
        `${capitalize(kind)} access was blocked. Allow it in your browser's site permissions (the icon in the address bar), then try again.`,
        detail,
      );
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new MediaAccessError(
        'DEVICE_NOT_FOUND',
        `No ${kind} was found. Connect one and try again — you can still use the rest of the call without it.`,
        detail,
      );
    case 'NotReadableError':
    case 'AbortError':
      return new MediaAccessError(
        'DEVICE_BUSY',
        `Your ${kind} is in use by another application. Close it and try again.`,
        detail,
      );
    case 'NotSupportedError':
    case 'TypeError':
      // Usually an insecure origin, occasionally a constraint set the browser
      // will not honour. Either way the user cannot fix it from the UI, so say
      // what would actually help.
      return new MediaAccessError(
        'MEDIA_UNSUPPORTED',
        `This browser refused the ${kind} request. Camera and microphone access requires an HTTPS page (or localhost).`,
        detail,
      );
    default:
      return new MediaAccessError(
        'MEDIA_UNKNOWN',
        `Could not start your ${kind}.`,
        detail,
      );
  }
}

function assertMediaAvailable(kind: 'camera' | 'microphone'): void {
  if (typeof navigator.mediaDevices?.getUserMedia === 'function') return;

  // The overwhelmingly common cause is an insecure origin. Browsers hide
  // mediaDevices entirely on http:// (localhost excepted), which looks like an
  // unsupported browser unless you know to check.
  if (!window.isSecureContext) {
    throw new MediaAccessError(
      'INSECURE_CONTEXT',
      `Your browser only allows ${kind} access over HTTPS. Open this page via https:// or on localhost.`,
      'navigator.mediaDevices unavailable in an insecure context',
    );
  }

  throw new MediaAccessError(
    'MEDIA_UNSUPPORTED',
    `This browser does not support ${kind} capture.`,
    'navigator.mediaDevices.getUserMedia is undefined',
  );
}

export async function getMicrophoneTrack(): Promise<MediaStreamTrack> {
  assertMediaAvailable('microphone');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS });
    const [track] = stream.getAudioTracks();
    if (!track) throw new Error('no audio track in the returned stream');
    log.info(`microphone started: ${track.label || 'default device'}`);
    return track;
  } catch (error) {
    if (error instanceof MediaAccessError) throw error;
    log.warn(`microphone request failed: ${describeError(error)}`);
    throw toMediaError(error, 'microphone');
  }
}

export async function getCameraTrack(): Promise<MediaStreamTrack> {
  assertMediaAvailable('camera');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: VIDEO_CONSTRAINTS });
    const [track] = stream.getVideoTracks();
    if (!track) throw new Error('no video track in the returned stream');
    log.info(`camera started: ${track.label || 'default device'}`);
    return track;
  } catch (error) {
    if (error instanceof MediaAccessError) throw error;
    log.warn(`camera request failed: ${describeError(error)}`);
    throw toMediaError(error, 'camera');
  }
}

/**
 * Is screen capture available at all?
 *
 * `getDisplayMedia` needs a secure context, and is absent on mobile browsers
 * entirely — iOS Safari and Android Chrome have no tab/window picker. Feature
 * detection lets the UI hide the control rather than offering a button that
 * can only fail.
 */
export function isScreenShareSupported(): boolean {
  return (
    typeof navigator.mediaDevices !== 'undefined' &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function' &&
    window.isSecureContext
  );
}

export interface ScreenShareAvailability {
  available: boolean;
  /** Null when available. Otherwise a plain-language explanation. */
  reason: string | null;
  /** True when the user could plausibly fix this themselves. */
  actionable: boolean;
}

/**
 * Why screen sharing is or is not available here.
 *
 * The control used to be hidden outright when unsupported, on the theory that
 * a button which can only fail is worse than no button. Real use proved that
 * wrong: a missing control reads as a broken app, and the user is left with no
 * idea whether the fault is theirs, the browser's, or ours. Saying so plainly
 * is better, and the two causes need different answers:
 *
 *  - Insecure origin — genuinely fixable, and the same reason the camera is
 *    unavailable. Worth telling them exactly what to change.
 *  - No getDisplayMedia — a hard platform limit. Neither iOS Safari nor
 *    Android Chrome implements screen capture at all, so no amount of code
 *    here can provide it. Say that, rather than implying they misconfigured
 *    something.
 */
export function screenShareAvailability(): ScreenShareAvailability {
  if (isScreenShareSupported()) return { available: true, reason: null, actionable: false };

  if (!window.isSecureContext) {
    return {
      available: false,
      actionable: true,
      reason:
        'Screen sharing needs a secure page. This tab is not on HTTPS, so the browser blocks screen capture — ' +
        'open the app over https:// (or on localhost) and it will appear.',
    };
  }

  return {
    available: false,
    actionable: false,
    reason:
      'This browser cannot share a screen. Phone browsers do not support it at all — iOS Safari and Android ' +
      'Chrome have no screen-capture API — so sharing has to be started from a desktop browser. You can still ' +
      'see a screen your peer shares, and use full screen and zoom on it.',
  };
}

/**
 * Raised when the user dismisses the screen picker.
 *
 * This is deliberately a distinct type from MediaAccessError. Changing your
 * mind at the picker is not a failure, and showing a red banner saying
 * "access blocked" for it would be actively misleading — the caller catches
 * this and does nothing.
 */
export class ScreenShareCancelled extends Error {
  constructor() {
    super('Screen share cancelled by the user');
    this.name = 'ScreenShareCancelled';
  }
}

export interface ScreenCapture {
  video: MediaStreamTrack;
  /**
   * System/tab audio, when the user ticked "Share audio" in the picker.
   *
   * Null is the normal case, not a failure: the checkbox is opt-in, and on
   * macOS and Firefox whole-screen capture cannot carry audio at all. The UI
   * only offers the shared-audio control when this is present.
   */
  audio: MediaStreamTrack | null;
}

/**
 * Prompt for a screen, window or tab and return its tracks.
 *
 * Audio rides a second, separately pre-negotiated audio transceiver rather
 * than being mixed into the microphone's — that keeps the two independently
 * mutable (you can mute your voice without muting the video you are showing)
 * and keeps the whole thing renegotiation-free.
 */
export async function getScreenCapture(): Promise<ScreenCapture> {
  if (!isScreenShareSupported()) {
    throw new MediaAccessError(
      'SCREEN_SHARE_UNSUPPORTED',
      window.isSecureContext
        ? 'This browser cannot share a screen. Screen sharing is unavailable on most mobile browsers — try a desktop browser.'
        : 'Screen sharing requires an HTTPS page (or localhost).',
      'navigator.mediaDevices.getDisplayMedia is unavailable',
    );
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 15, max: 30 },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      // Opt-in in the picker. Chrome offers it for a tab or a whole screen on
      // Windows/ChromeOS; elsewhere the user simply gets no audio track.
      audio: {
        // Screen audio is not speech, so the voice-oriented processing that
        // helps a microphone actively harms it — echo cancellation would duck
        // the very audio being shared.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
  } catch (error) {
    const name = error instanceof DOMException ? error.name : '';
    // The picker's Cancel button and a policy block both surface as
    // NotAllowedError, but a cancellation is by far the common case and is
    // not something to report.
    if (name === 'NotAllowedError' || name === 'AbortError') {
      log.info('screen share cancelled at the picker');
      throw new ScreenShareCancelled();
    }
    log.warn(`screen share failed: ${describeError(error)}`);
    throw new MediaAccessError(
      'MEDIA_UNKNOWN',
      'Could not start screen sharing.',
      describeError(error),
    );
  }

  const [video] = stream.getVideoTracks();
  if (!video) {
    stream.getTracks().forEach((t) => t.stop());
    throw new MediaAccessError('MEDIA_UNKNOWN', 'Could not start screen sharing.', 'no video track returned');
  }

  // Tell the encoder this is mostly-static detail, not motion. It biases
  // toward sharper text over a higher frame rate, which is what makes shared
  // code and documents legible at a low bitrate.
  if ('contentHint' in video) video.contentHint = 'detail';

  const [audio] = stream.getAudioTracks();
  if (audio && 'contentHint' in audio) {
    // 'music' keeps the full frequency range instead of optimising for speech.
    audio.contentHint = 'music';
  }
  // Anything beyond the first audio track is unused; stop it rather than
  // leaving a capture running with no consumer.
  for (const extra of stream.getAudioTracks().slice(1)) extra.stop();

  log.info(
    `screen share started: ${video.label || 'display surface'}` +
      (audio ? ` (with audio: ${audio.label || 'system audio'})` : ' (no audio shared)'),
  );

  return { video, audio: audio ?? null };
}

/**
 * Stop tracks and release the hardware.
 *
 * Calling stop() is what actually turns the camera indicator light off. Merely
 * dropping the reference does not; the track stays live until stopped or
 * garbage collected at some unpredictable later moment.
 */
export function stopTracks(...tracks: (MediaStreamTrack | null | undefined)[]): void {
  for (const track of tracks) {
    if (!track) continue;
    try {
      track.stop();
    } catch (error) {
      log.debug(`failed to stop ${track.kind} track: ${describeError(error)}`);
    }
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
