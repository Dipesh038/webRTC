/**
 * Orchestrates one room: signaling in, peer connection out, media and chat on
 * top.
 *
 * The division of labour is deliberate. `PeerSession` owns everything that
 * touches RTCPeerConnection and knows nothing about React; this hook owns the
 * lifecycle and mirrors the interesting parts into render state. Keeping the
 * WebRTC logic out of the component tree is what makes it possible to reason
 * about — and to tear down correctly, which is most of the difficulty in a
 * real WebRTC app.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ServerMessage } from '@shared/protocol';
import { SIGNAL_ERROR_TEXT } from '@shared/protocol';
import {
  EMPTY_STATS,
  type AppError,
  type CallStatus,
  type ChatMessage,
  type ConnectionStats,
  type MediaState,
  type RoomStatus,
  type SignalingStatus,
  type TrackSlot,
  type VideoSource,
} from '../types';
import { PeerSession, type DataChannelState } from '../services/webrtc';
import { fetchIceConfig, describeIceServers, type ResolvedIceConfig } from '../services/iceConfig';
import {
  getCameraTrack,
  getMicrophoneTrack,
  getScreenCapture,
  screenShareAvailability,
  MediaAccessError,
  ScreenShareCancelled,
  stopTracks,
} from '../services/media';
import { createLogger, describeError } from '../services/logger';
import { useSignaling } from './SignalingProvider';

const log = createLogger('call');

export interface IceInfo {
  servers: string[];
  turnConfigured: boolean;
  forceRelay: boolean;
  degraded: boolean;
}

export interface UseCallResult {
  callStatus: CallStatus;
  roomStatus: RoomStatus;
  signalingStatus: SignalingStatus;
  peerConnectionState: RTCPeerConnectionState;
  iceConnectionState: RTCIceConnectionState;
  iceGatheringState: RTCIceGathererState;
  dataChannelState: DataChannelState;
  /** Perfect-negotiation role, once the server has assigned it. */
  polite: boolean | null;
  stats: ConnectionStats;
  iceInfo: IceInfo | null;

  localStream: MediaStream;
  remoteStream: MediaStream | null;
  /** Bumped whenever a local track is added or removed, so <video> re-syncs. */
  localRevision: number;

  micOn: boolean;
  camOn: boolean;
  screenOn: boolean;
  /** True when the active screen share is also carrying audio. */
  screenAudioAvailable: boolean;
  /** Whether that shared audio is currently un-muted. */
  screenAudioOn: boolean;
  micBusy: boolean;
  camBusy: boolean;
  screenBusy: boolean;
  /** False on browsers without getDisplayMedia. The control is still shown. */
  screenShareSupported: boolean;
  /** Why it is unavailable, in plain language. Null when it works. */
  screenShareUnavailableReason: string | null;
  remoteMedia: MediaState;

  messages: ChatMessage[];
  unreadCount: number;

  error: AppError | null;

  toggleMic: () => Promise<void>;
  toggleCam: () => Promise<void>;
  toggleScreenShare: () => Promise<void>;
  toggleScreenAudio: () => void;
  sendChat: (text: string) => boolean;
  markChatRead: () => void;
  endCall: () => void;
  dismissError: () => void;
}

export function useCall(roomId: string, onLeave: () => void): UseCallResult {
  const { client, status: signalingStatus } = useSignaling();

  // --- Render state --------------------------------------------------------
  const [roomStatus, setRoomStatus] = useState<RoomStatus>('joining');
  const [polite, setPolite] = useState<boolean | null>(null);
  const [peerConnectionState, setPeerConnectionState] = useState<RTCPeerConnectionState>('new');
  const [iceConnectionState, setIceConnectionState] = useState<RTCIceConnectionState>('new');
  const [iceGatheringState, setIceGatheringState] = useState<RTCIceGathererState>('new');
  const [dataChannelState, setDataChannelState] = useState<DataChannelState>('closed');
  const [stats, setStats] = useState<ConnectionStats>(EMPTY_STATS);
  const [iceInfo, setIceInfo] = useState<IceInfo | null>(null);

  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [localRevision, setLocalRevision] = useState(0);
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [screenAudioAvailable, setScreenAudioAvailable] = useState(false);
  const [screenAudioOn, setScreenAudioOn] = useState(false);
  const [micBusy, setMicBusy] = useState(false);
  const [camBusy, setCamBusy] = useState(false);
  const [screenBusy, setScreenBusy] = useState(false);
  const [remoteMedia, setRemoteMedia] = useState<MediaState>({
    audio: false,
    video: false,
    screen: false,
    screenAudio: false,
  });
  const screenShare = useMemo(() => screenShareAvailability(), []);
  const screenShareSupported = screenShare.available;

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const [error, setError] = useState<AppError | null>(null);

  // --- Mutable, non-rendering state ---------------------------------------
  const sessionRef = useRef<PeerSession | null>(null);
  const iceConfigRef = useRef<ResolvedIceConfig | null>(null);
  const politeRef = useRef<boolean | null>(null);
  const peerPresentRef = useRef(false);
  const localStreamRef = useRef<MediaStream | null>(null);
  localStreamRef.current ??= new MediaStream();
  const localTracksRef = useRef<Record<TrackSlot, MediaStreamTrack | null>>({
    mic: null,
    video: null,
    screenAudio: null,
  });
  /** Whether the video track currently on the sender is a camera or a screen. */
  const videoSourceRef = useRef<VideoSource>(null);
  /** Was the camera on when sharing began? Drives the restore when it stops. */
  const cameraBeforeShareRef = useRef(false);
  const leavingRef = useRef(false);
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;

  const localStream = localStreamRef.current;

  // -------------------------------------------------------------------------
  // Peer session lifecycle
  // -------------------------------------------------------------------------

  const destroySession = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    sessionRef.current = null;
    session.close();

    setPeerConnectionState('closed');
    setIceConnectionState('closed');
    setDataChannelState('closed');
    setStats(EMPTY_STATS);
    setRemoteStream(null);
    setRemoteMedia({ audio: false, video: false, screen: false, screenAudio: false });
  }, []);

  /**
   * Create the RTCPeerConnection. Called once both preconditions hold: the ICE
   * configuration has been fetched, and the server has told us our role. Those
   * two arrive independently, so whichever finishes last triggers this.
   */
  const ensureSession = useCallback(() => {
    if (sessionRef.current || leavingRef.current) return;

    const iceConfig = iceConfigRef.current;
    const politeRole = politeRef.current;
    if (!iceConfig || politeRole === null || !peerPresentRef.current) return;

    log.info(`starting peer session as the ${politeRole ? 'polite' : 'impolite'} peer`);

    const session = new PeerSession({ configuration: iceConfig.rtcConfig, polite: politeRole });
    sessionRef.current = session;

    session.events.on('local-description', (description) => client.sendDescription(description));
    session.events.on('local-candidate', (candidate) => client.sendIceCandidate(candidate));
    session.events.on('connection-state', setPeerConnectionState);
    session.events.on('ice-state', setIceConnectionState);
    session.events.on('ice-gathering-state', setIceGatheringState);
    session.events.on('data-state', setDataChannelState);
    session.events.on('stats', setStats);
    session.events.on('remote-stream', setRemoteStream);
    session.events.on('remote-media-state', setRemoteMedia);

    session.events.on('chat', (message) => {
      setMessages((current) => [...current, message]);
      setUnreadCount((count) => count + 1);
    });

    session.events.on('error', (peerError) => {
      setError({
        code: 'PEER_FAILED',
        message: peerError.message,
        detail: peerError.detail,
        fatal: peerError.fatal,
      });
    });

    // Adopt any media the user turned on while waiting for a peer.
    void session.setLocalTrack('mic', localTracksRef.current.mic);
    void session.setLocalTrack('video', localTracksRef.current.video, videoSourceRef.current);
    void session.setLocalTrack('screenAudio', localTracksRef.current.screenAudio);

    setPeerConnectionState(session.connectionState);
  }, [client]);

  // --- Load the ICE configuration once -------------------------------------
  useEffect(() => {
    const abort = new AbortController();

    fetchIceConfig(abort.signal)
      .then((config) => {
        if (abort.signal.aborted) return;
        iceConfigRef.current = config;
        setIceInfo({
          servers: describeIceServers(config.rtcConfig),
          turnConfigured: config.turnConfigured,
          forceRelay: config.forceRelay,
          degraded: config.degraded,
        });
        ensureSession();
      })
      .catch((cause) => {
        if (abort.signal.aborted) return;
        log.error(`ICE configuration failed: ${describeError(cause)}`);
        setError({
          code: 'NETWORK',
          message: 'Could not reach the server to set up the connection. Check your network and reload.',
          detail: describeError(cause),
          fatal: true,
        });
      });

    return () => abort.abort();
  }, [ensureSession]);

  // -------------------------------------------------------------------------
  // Signaling
  // -------------------------------------------------------------------------

  useEffect(() => {
    const off = client.events.on('message', (message: ServerMessage) => {
      switch (message.type) {
        case 'room-created':
        case 'room-joined': {
          if (message.roomId !== roomId) return;
          log.info(`in room ${message.roomId}; peer ${message.peerPresent ? 'present' : 'not here yet'}`);
          politeRef.current = message.polite;
          setPolite(message.polite);
          peerPresentRef.current = message.peerPresent;
          setRoomStatus(message.peerPresent ? 'peer-present' : 'waiting-for-peer');
          setError(null);
          if (message.peerPresent) ensureSession();
          return;
        }

        case 'peer-joined': {
          log.info('peer joined the room');
          peerPresentRef.current = true;
          setRoomStatus('peer-present');
          ensureSession();
          return;
        }

        case 'peer-left': {
          log.info(`peer left (${message.reason})`);
          peerPresentRef.current = false;
          // The connection is specific to that peer. Tear it down rather than
          // trying to reuse it — a fresh RTCPeerConnection for a fresh peer is
          // both simpler and what the spec expects.
          destroySession();
          setRoomStatus('waiting-for-peer');
          setDataChannelState('closed');
          return;
        }

        case 'offer':
        case 'answer': {
          void sessionRef.current?.handleRemoteDescription(message.description);
          return;
        }

        case 'ice-candidate': {
          void sessionRef.current?.addRemoteCandidate(message.candidate);
          return;
        }

        case 'error': {
          log.error(`signaling error ${message.code}: ${message.message}`);
          setError({
            code: message.code,
            message: message.message || SIGNAL_ERROR_TEXT[message.code],
            fatal: message.fatal,
          });
          if (message.fatal) {
            setRoomStatus('error');
            destroySession();
          }
          return;
        }

        default:
          return;
      }
    });

    return off;
  }, [client, roomId, ensureSession, destroySession]);

  // --- Join on mount, tidy up on unmount -----------------------------------
  useEffect(() => {
    leavingRef.current = false;
    setRoomStatus('joining');
    client.joinRoom(roomId);

    return () => {
      destroySession();
      client.leaveRoom();
    };
  }, [client, roomId, destroySession]);

  // --- Release the camera and microphone when the page goes away -----------
  useEffect(() => {
    const release = () => {
      sessionRef.current?.close();
      sessionRef.current = null;
      stopTracks(
        localTracksRef.current.mic,
        localTracksRef.current.video,
        localTracksRef.current.screenAudio,
      );
      localTracksRef.current = { mic: null, video: null, screenAudio: null };
    };

    // `pagehide` fires for back/forward-cache navigations where `unload` does
    // not, so it is the reliable place to drop hardware.
    window.addEventListener('pagehide', release);
    return () => window.removeEventListener('pagehide', release);
  }, []);

  // --- Unmount: stop every local track --------------------------------------
  useEffect(
    () => () => {
      stopTracks(
        localTracksRef.current.mic,
        localTracksRef.current.video,
        localTracksRef.current.screenAudio,
      );
      localTracksRef.current = { mic: null, video: null, screenAudio: null };
    },
    [],
  );

  // -------------------------------------------------------------------------
  // Local media
  // -------------------------------------------------------------------------

  const syncLocalStream = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    // Screen audio is deliberately excluded from the local preview: playing
    // your own captured system audio back through your speakers is a feedback
    // loop. It is still sent to the peer.
    const wanted = [localTracksRef.current.mic, localTracksRef.current.video].filter(
      (track): track is MediaStreamTrack => track !== null,
    );

    for (const track of stream.getTracks()) {
      if (!wanted.includes(track)) stream.removeTrack(track);
    }
    for (const track of wanted) {
      if (!stream.getTracks().includes(track)) stream.addTrack(track);
    }

    setLocalRevision((revision) => revision + 1);
  }, []);

  const reportMediaError = useCallback((cause: unknown) => {
    if (cause instanceof MediaAccessError) {
      setError({ code: cause.code, message: cause.message, detail: cause.detail, fatal: false });
      return;
    }
    setError({
      code: 'MEDIA_UNKNOWN',
      message: 'Could not access that device.',
      detail: describeError(cause),
      fatal: false,
    });
  }, []);

  const setTrack = useCallback(
    async (slot: TrackSlot, track: MediaStreamTrack | null, source: VideoSource = null) => {
      const previous = localTracksRef.current[slot];
      localTracksRef.current[slot] = track;
      if (slot === 'video') videoSourceRef.current = track ? source : null;
      await sessionRef.current?.setLocalTrack(slot, track, source);
      // Stop the old track only after the sender has let go of it.
      if (previous && previous !== track) stopTracks(previous);
      syncLocalStream();
    },
    [syncLocalStream],
  );

  const toggleMic = useCallback(async () => {
    if (micBusy) return;
    setMicBusy(true);
    try {
      if (localTracksRef.current.mic) {
        // Stopping rather than muting releases the microphone outright, so the
        // browser's recording indicator goes away. Re-enabling does not prompt
        // again once permission has been granted.
        await setTrack('mic', null);
        setMicOn(false);
        return;
      }
      const track = await getMicrophoneTrack();
      track.onended = () => {
        localTracksRef.current.mic = null;
        setMicOn(false);
        syncLocalStream();
      };
      await setTrack('mic', track);
      setMicOn(true);
      setError((current) => (current && !current.fatal ? null : current));
    } catch (cause) {
      reportMediaError(cause);
      setMicOn(false);
    } finally {
      setMicBusy(false);
    }
  }, [micBusy, setTrack, syncLocalStream, reportMediaError]);

  /** Acquire the camera and put it on the video sender. */
  const startCamera = useCallback(async () => {
    const track = await getCameraTrack();
    // Fires if the device is unplugged or the permission is revoked mid-call.
    track.onended = () => {
      localTracksRef.current.video = null;
      videoSourceRef.current = null;
      setCamOn(false);
      syncLocalStream();
    };
    await setTrack('video', track, 'camera');
    setCamOn(true);
  }, [setTrack, syncLocalStream]);

  const toggleCam = useCallback(async () => {
    if (camBusy || screenBusy) return;
    setCamBusy(true);
    try {
      // Turning the camera on while sharing takes the video sender back.
      // They are mutually exclusive, so there is nothing to restore afterwards.
      if (videoSourceRef.current === 'screen') {
        cameraBeforeShareRef.current = false;
        await setTrack('screenAudio', null);
        setScreenOn(false);
        setScreenAudioAvailable(false);
        setScreenAudioOn(false);
        await startCamera();
        setError((current) => (current && !current.fatal ? null : current));
        return;
      }

      if (localTracksRef.current.video) {
        await setTrack('video', null);
        setCamOn(false);
        return;
      }

      await startCamera();
      setError((current) => (current && !current.fatal ? null : current));
    } catch (cause) {
      reportMediaError(cause);
      setCamOn(false);
    } finally {
      setCamBusy(false);
    }
  }, [camBusy, screenBusy, setTrack, startCamera, reportMediaError]);

  /**
   * Start or stop sharing a screen.
   *
   * Screen and camera feed the same pre-negotiated video sender, so this is a
   * `replaceTrack()` — no renegotiation, no offer/answer round trip, and the
   * peer sees the switch immediately.
   */
  const toggleScreenShare = useCallback(async () => {
    // Unsupported here: say why instead of silently ignoring the tap.
    if (!screenShare.available) {
      setError({
        code: 'SCREEN_SHARE_UNSUPPORTED',
        message: screenShare.reason ?? 'Screen sharing is unavailable in this browser.',
        fatal: false,
      });
      return;
    }
    if (screenBusy || camBusy) return;
    setScreenBusy(true);
    try {
      // --- Stop sharing -----------------------------------------------------
      if (videoSourceRef.current === 'screen') {
        const restoreCamera = cameraBeforeShareRef.current;
        cameraBeforeShareRef.current = false;
        await setTrack('video', null);
        await setTrack('screenAudio', null);
        setScreenOn(false);
        setCamOn(false);
        setScreenAudioAvailable(false);
        setScreenAudioOn(false);
        // Put the camera back if it was on before sharing started, so the user
        // ends up where they left off rather than mysteriously off-camera.
        if (restoreCamera) {
          try {
            await startCamera();
          } catch (cause) {
            reportMediaError(cause);
          }
        }
        return;
      }

      // --- Start sharing ----------------------------------------------------
      const capture = await getScreenCapture();
      const track = capture.video;
      // The browser's own "Stop sharing" bar bypasses our UI entirely, so the
      // track's `ended` event is the authoritative signal — without handling
      // it the app would keep claiming to share a dead track.
      track.onended = () => {
        const restoreCamera = cameraBeforeShareRef.current;
        cameraBeforeShareRef.current = false;
        const sharedAudio = localTracksRef.current.screenAudio;
        localTracksRef.current.video = null;
        localTracksRef.current.screenAudio = null;
        videoSourceRef.current = null;
        setScreenOn(false);
        setCamOn(false);
        setScreenAudioAvailable(false);
        setScreenAudioOn(false);
        syncLocalStream();
        void sessionRef.current?.setLocalTrack('video', null);
        void sessionRef.current?.setLocalTrack('screenAudio', null);
        stopTracks(sharedAudio);
        if (restoreCamera) void startCamera().catch(reportMediaError);
      };

      cameraBeforeShareRef.current = camOn;
      await setTrack('video', track, 'screen');

      // Audio only exists if the user ticked "Share audio" in the picker; on
      // several platforms it is not offered at all. Absence is normal.
      if (capture.audio) {
        capture.audio.onended = () => {
          localTracksRef.current.screenAudio = null;
          setScreenAudioAvailable(false);
          setScreenAudioOn(false);
          void sessionRef.current?.setLocalTrack('screenAudio', null);
        };
        await setTrack('screenAudio', capture.audio);
        setScreenAudioAvailable(true);
        setScreenAudioOn(true);
      } else {
        setScreenAudioAvailable(false);
        setScreenAudioOn(false);
      }

      setScreenOn(true);
      setCamOn(false);
      setError((current) => (current && !current.fatal ? null : current));
    } catch (cause) {
      // Dismissing the picker is a decision, not a failure — say nothing.
      if (cause instanceof ScreenShareCancelled) {
        log.info('screen share cancelled');
        return;
      }
      reportMediaError(cause);
      setScreenOn(false);
    } finally {
      setScreenBusy(false);
    }
  }, [screenShare, screenBusy, camBusy, camOn, setTrack, startCamera, syncLocalStream, reportMediaError]);

  /**
   * Mute or unmute the audio travelling with the screen share.
   *
   * `enabled = false` rather than dropping the track: it silences the stream
   * instantly, keeps the capture alive so unmuting is immediate, and needs no
   * renegotiation. The peer is told over the data channel so its UI can show
   * the shared audio as muted.
   */
  const toggleScreenAudio = useCallback(() => {
    const track = localTracksRef.current.screenAudio;
    if (!track) return;
    const next = !track.enabled;
    track.enabled = next;
    setScreenAudioOn(next);
    sessionRef.current?.broadcastMediaState(true);
  }, []);

  // -------------------------------------------------------------------------
  // Chat
  // -------------------------------------------------------------------------

  const sendChat = useCallback((text: string): boolean => {
    const session = sessionRef.current;
    if (!session) return false;
    const message = session.sendChat(text);
    if (!message) return false;
    setMessages((current) => [...current, message]);
    return true;
  }, []);

  const markChatRead = useCallback(() => setUnreadCount(0), []);

  // -------------------------------------------------------------------------
  // Leaving
  // -------------------------------------------------------------------------

  const endCall = useCallback(() => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    log.info('ending the call');

    destroySession();
    stopTracks(
      localTracksRef.current.mic,
      localTracksRef.current.video,
      localTracksRef.current.screenAudio,
    );
    localTracksRef.current = { mic: null, video: null, screenAudio: null };
    syncLocalStream();
    videoSourceRef.current = null;
    cameraBeforeShareRef.current = false;
    setMicOn(false);
    setCamOn(false);
    setScreenOn(false);
    setScreenAudioAvailable(false);
    setScreenAudioOn(false);
    setMessages([]);

    client.leaveRoom();
    setRoomStatus('left');
    onLeaveRef.current();
  }, [client, destroySession, syncLocalStream]);

  const dismissError = useCallback(() => setError(null), []);

  const callStatus = useMemo(
    () => deriveCallStatus({ roomStatus, signalingStatus, peerConnectionState, error }),
    [roomStatus, signalingStatus, peerConnectionState, error],
  );

  return {
    callStatus,
    roomStatus,
    signalingStatus,
    peerConnectionState,
    iceConnectionState,
    iceGatheringState,
    dataChannelState,
    polite,
    stats,
    iceInfo,
    localStream,
    remoteStream,
    localRevision,
    micOn,
    camOn,
    screenOn,
    screenAudioAvailable,
    screenAudioOn,
    micBusy,
    camBusy,
    screenBusy,
    screenShareSupported,
    screenShareUnavailableReason: screenShare.reason,
    remoteMedia,
    messages,
    unreadCount,
    error,
    toggleMic,
    toggleCam,
    toggleScreenShare,
    toggleScreenAudio,
    sendChat,
    markChatRead,
    endCall,
    dismissError,
  };
}

/**
 * Collapse three independent states into the one word the header shows.
 *
 * The ordering encodes what a user most needs to know first. In particular a
 * signaling reconnect is only worth mentioning while the peer connection is
 * *not* up — once media is flowing directly, the signaling socket dropping is
 * invisible to the call and reporting it would be misleading.
 */
function deriveCallStatus(input: {
  roomStatus: RoomStatus;
  signalingStatus: SignalingStatus;
  peerConnectionState: RTCPeerConnectionState;
  error: AppError | null;
}): CallStatus {
  const { roomStatus, signalingStatus, peerConnectionState, error } = input;

  if (roomStatus === 'left') return 'ended';
  if (roomStatus === 'error' || (error?.fatal && peerConnectionState !== 'connected')) return 'failed';

  if (peerConnectionState === 'connected') return 'connected';
  if (peerConnectionState === 'failed') return 'failed';

  if (signalingStatus === 'reconnecting' || signalingStatus === 'error') return 'reconnecting';
  if (roomStatus === 'joining' || signalingStatus === 'connecting') return 'initialising';
  if (roomStatus === 'waiting-for-peer') return 'waiting-for-peer';

  if (peerConnectionState === 'disconnected') return 'disconnected';
  return 'connecting';
}

export const CALL_STATUS_LABEL: Record<CallStatus, string> = {
  initialising: 'Joining room…',
  'waiting-for-peer': 'Waiting for peer',
  connecting: 'Connecting…',
  connected: 'Connected',
  reconnecting: 'Reconnecting…',
  disconnected: 'Disconnected',
  failed: 'Connection failed',
  ended: 'Call ended',
};
