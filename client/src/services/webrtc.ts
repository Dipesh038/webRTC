/**
 * The RTCPeerConnection wrapper — the actual peer-to-peer layer.
 *
 * Two design decisions shape this file.
 *
 * 1. Perfect negotiation (per the WebRTC spec's recommended pattern).
 *    Either side may want to renegotiate at any time, and if both do so at
 *    once you get "glare": two offers crossing on the wire, and at least one
 *    peer in a signaling state that cannot accept the other's offer. Rather
 *    than trying to prevent that with turn-taking, we assign each peer a role
 *    on the server — one polite, one impolite — and resolve collisions when
 *    they happen. The polite peer rolls its own offer back and accepts the
 *    incoming one; the impolite peer ignores the collision and carries on.
 *    Exactly one offer survives, always, with no deadlock and no retry loop.
 *
 * 2. Pre-negotiated sendrecv transceivers.
 *    Three transceivers — microphone, screen audio and video — are established
 *    up front, in `sendrecv`, before either user has touched a camera. Turning
 *    any of them on later is then a `sender.replaceTrack()`, which by spec
 *    requires no renegotiation at all. The alternative (addTrack on demand)
 *    forces a full offer/answer round trip every time somebody toggles their
 *    camera or starts sharing, which is both slower and a reliable source of
 *    glare. Here a call needs one negotiation for its entire lifetime.
 *
 * Note what is absent: any path back to the signaling server for media. Once
 * `connectionState` reaches 'connected', audio, video and chat all move
 * directly between the two browsers (or through TURN, if no direct path was
 * found — see StatsReader for how that is detected and surfaced).
 */

import type { IceCandidatePayload, SessionDescriptionPayload } from '@shared/protocol';
import type { ChatMessage, ConnectionStats, MediaState, TrackSlot, VideoSource } from '../types';
import { Emitter } from './emitter';
import { createLogger, describeError } from './logger';
import { decodeDataMessage, encodeDataMessage, mediaStateMessage, sanitizeChatText } from './dataProtocol';
import { StatsReader } from './stats';

const log = createLogger('webrtc');

const STATS_INTERVAL_MS = 1000;
/** How long 'disconnected' is tolerated before we treat it as a real failure. */
const DISCONNECT_GRACE_MS = 6000;
const MAX_ICE_RESTARTS = 3;

export type DataChannelState = 'closed' | 'connecting' | 'open';

export interface PeerSessionEvents {
  /** An SDP offer or answer that must be sent to the peer via signaling. */
  'local-description': SessionDescriptionPayload;
  /** A local ICE candidate for the peer; null means end-of-candidates. */
  'local-candidate': IceCandidatePayload | null;
  'connection-state': RTCPeerConnectionState;
  'ice-state': RTCIceConnectionState;
  'ice-gathering-state': RTCIceGathererState;
  'signaling-state': RTCSignalingState;
  'remote-stream': MediaStream;
  'remote-media-state': MediaState;
  'data-state': DataChannelState;
  'chat': ChatMessage;
  stats: ConnectionStats;
  error: { message: string; detail: string; fatal: boolean };
}

export interface PeerSessionOptions {
  configuration: RTCConfiguration;
  /**
   * Perfect-negotiation role, assigned by the signaling server. The impolite
   * peer also owns the initial offer and creates the DataChannel, so exactly
   * one side drives setup.
   */
  polite: boolean;
}

export class PeerSession {
  readonly events = new Emitter<PeerSessionEvents>();
  readonly polite: boolean;

  private readonly pc: RTCPeerConnection;
  private readonly statsReader: StatsReader;

  // --- Perfect-negotiation bookkeeping (see the spec's reference algorithm) --
  private makingOffer = false;
  private ignoreOffer = false;
  private isSettingRemoteAnswerPending = false;

  private dataChannel: RTCDataChannel | null = null;

  /**
   * One transceiver per logical stream, all pre-negotiated in `sendrecv`.
   *
   * There are *two* audio transceivers on purpose. The microphone and any
   * audio that comes with a screen share are different things: you must be
   * able to mute your voice without silencing the video you are presenting,
   * and mixing them into one track would make that impossible. Negotiating
   * both up front means enabling screen audio later is still just a
   * `replaceTrack()` — no renegotiation, same as everything else here.
   */
  private micTransceiver: RTCRtpTransceiver | null = null;
  private screenAudioTransceiver: RTCRtpTransceiver | null = null;
  private videoTransceiver: RTCRtpTransceiver | null = null;

  /** Tracks the user has enabled, held here so they survive renegotiation. */
  private readonly localTracks: Record<TrackSlot, MediaStreamTrack | null> = {
    mic: null,
    video: null,
    screenAudio: null,
  };

  /** Whether `localTracks.video` is a camera or a screen capture. */
  private videoSource: VideoSource = null;

  /** Last screen-share flags the peer reported over the data channel. */
  private remoteScreenShare = false;
  private remoteScreenAudio = false;

  private readonly remoteStream = new MediaStream();
  private remoteStreamAnnounced = false;

  /** Candidates that arrived before setRemoteDescription; flushed afterwards. */
  private pendingCandidates: RTCIceCandidateInit[] = [];

  private statsTimer: number | null = null;
  private disconnectTimer: number | null = null;
  private iceRestartCount = 0;
  private closed = false;
  private lastSentMediaState: MediaState | null = null;

  constructor(options: PeerSessionOptions) {
    this.polite = options.polite;
    this.pc = new RTCPeerConnection(options.configuration);
    this.statsReader = new StatsReader(this.pc);

    this.attachPeerConnectionHandlers();

    if (!this.polite) {
      // The impolite peer sets the table: it opens the DataChannel and adds
      // the transceivers, which fires `negotiationneeded` and produces the
      // first offer. The polite peer stays quiet until that offer arrives, so
      // in the ordinary case there is no collision to resolve at all.
      this.createDataChannel();
      // Order matters: the polite peer maps these back by m-line position, so
      // microphone must always be the first audio section and screen audio the
      // second.
      this.micTransceiver = this.pc.addTransceiver('audio', { direction: 'sendrecv' });
      this.screenAudioTransceiver = this.pc.addTransceiver('audio', { direction: 'sendrecv' });
      this.videoTransceiver = this.pc.addTransceiver('video', { direction: 'sendrecv' });
      log.info('created data channel and mic/screen-audio/video transceivers (impolite peer)');
    } else {
      log.info('waiting for the initial offer (polite peer)');
    }
  }

  get connectionState(): RTCPeerConnectionState {
    return this.pc.connectionState;
  }

  get iceConnectionState(): RTCIceConnectionState {
    return this.pc.iceConnectionState;
  }

  get dataChannelState(): DataChannelState {
    if (!this.dataChannel) return 'closed';
    return this.dataChannel.readyState === 'open'
      ? 'open'
      : this.dataChannel.readyState === 'connecting'
        ? 'connecting'
        : 'closed';
  }

  get remoteMediaStream(): MediaStream {
    return this.remoteStream;
  }

  // -------------------------------------------------------------------------
  // Peer connection wiring
  // -------------------------------------------------------------------------

  private attachPeerConnectionHandlers(): void {
    this.pc.onnegotiationneeded = async () => {
      if (this.closed) return;
      try {
        this.makingOffer = true;
        // The no-argument form asks the browser to create the right kind of
        // description for the current signaling state — no createOffer/
        // createAnswer branching, and no chance of the two disagreeing.
        await this.pc.setLocalDescription();
        this.emitLocalDescription();
      } catch (error) {
        log.error(`negotiation failed: ${describeError(error)}`);
        this.events.emit('error', {
          message: 'Could not negotiate the connection with your peer.',
          detail: describeError(error),
          fatal: false,
        });
      } finally {
        this.makingOffer = false;
      }
    };

    this.pc.onicecandidate = ({ candidate }) => {
      if (this.closed) return;
      if (!candidate) {
        // End-of-candidates. Telling the peer explicitly lets its ICE agent
        // stop waiting for more and conclude checking sooner.
        this.events.emit('local-candidate', null);
        return;
      }
      this.events.emit('local-candidate', {
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid,
        sdpMLineIndex: candidate.sdpMLineIndex,
        usernameFragment: candidate.usernameFragment ?? null,
      });
    };

    this.pc.ontrack = (event) => {
      const { track } = event;
      log.info(`remote ${track.kind} track received`);

      this.remoteStream.addTrack(track);

      // `mute`/`unmute` on a remote track reflect whether RTP is actually
      // arriving. They are a useful backstop for the peer's own media-state
      // messages — for instance if the DataChannel has not opened yet.
      track.onunmute = () => this.events.emit('remote-media-state', this.deriveRemoteMediaState());
      track.onmute = () => this.events.emit('remote-media-state', this.deriveRemoteMediaState());
      track.onended = () => {
        this.remoteStream.removeTrack(track);
        this.events.emit('remote-media-state', this.deriveRemoteMediaState());
      };

      if (!this.remoteStreamAnnounced) {
        this.remoteStreamAnnounced = true;
        this.events.emit('remote-stream', this.remoteStream);
      }
    };

    this.pc.ondatachannel = (event) => {
      log.info(`data channel "${event.channel.label}" offered by peer`);
      this.attachDataChannel(event.channel);
    };

    this.pc.onconnectionstatechange = () => {
      const state = this.pc.connectionState;
      log.info(`connection state: ${state}`);
      this.events.emit('connection-state', state);

      if (state === 'connected') {
        this.clearDisconnectTimer();
        this.iceRestartCount = 0;
        this.startStats();
        // The peer may have missed our media state while connecting.
        this.broadcastMediaState(true);
      } else {
        this.stopStats();
      }

      if (state === 'disconnected') {
        // 'disconnected' is frequently transient — a Wi-Fi handoff, a few
        // seconds of packet loss. Give ICE a chance to recover on its own
        // before escalating to a restart.
        this.scheduleDisconnectEscalation();
      }

      if (state === 'failed') {
        this.clearDisconnectTimer();
        void this.attemptIceRestart('connection failed');
      }
    };

    this.pc.oniceconnectionstatechange = () => {
      const state = this.pc.iceConnectionState;
      log.info(`ICE connection state: ${state}`);
      this.events.emit('ice-state', state);
      if (state === 'failed') void this.attemptIceRestart('ICE failed');
    };

    this.pc.onicegatheringstatechange = () => {
      this.events.emit('ice-gathering-state', this.pc.iceGatheringState);
    };

    this.pc.onsignalingstatechange = () => {
      this.events.emit('signaling-state', this.pc.signalingState);
    };

    this.pc.onicecandidateerror = (event) => {
      const error = event as RTCPeerConnectionIceErrorEvent;
      // 701 is "STUN/TURN server unreachable" for one candidate — routine when
      // several servers are configured and one is down. Not user-facing.
      log.warn(`ICE candidate error ${error.errorCode}: ${error.errorText} (${error.url ?? 'unknown server'})`);
    };
  }

  // -------------------------------------------------------------------------
  // Signaling input
  // -------------------------------------------------------------------------

  /**
   * Handle an SDP offer or answer from the peer.
   *
   * This is the perfect-negotiation core. The `readyForOffer` test asks: could
   * we accept an offer right now? If not, and the incoming message is an offer,
   * we have glare — and the roles decide who yields.
   */
  async handleRemoteDescription(description: SessionDescriptionPayload): Promise<void> {
    if (this.closed) return;

    try {
      const readyForOffer =
        !this.makingOffer && (this.pc.signalingState === 'stable' || this.isSettingRemoteAnswerPending);
      const offerCollision = description.type === 'offer' && !readyForOffer;

      this.ignoreOffer = !this.polite && offerCollision;
      if (this.ignoreOffer) {
        log.warn('ignoring a colliding offer (impolite peer wins the tie)');
        return;
      }

      if (offerCollision) {
        // We are polite, so we yield. setRemoteDescription performs an
        // implicit rollback of our own local offer; any candidates we buffered
        // for that aborted negotiation are now meaningless.
        log.warn('yielding to a colliding offer (polite peer rolls back)');
        this.pendingCandidates = [];
      }

      this.isSettingRemoteAnswerPending = description.type === 'answer';
      await this.pc.setRemoteDescription(description);
      this.isSettingRemoteAnswerPending = false;

      await this.flushPendingCandidates();

      if (description.type === 'offer') {
        // The transceivers this offer created default to recvonly on our side.
        // Opening them to sendrecv *before* answering is what lets this peer
        // turn its camera on later without a second negotiation.
        this.adoptTransceivers();
        this.openSendDirections();
        this.applyLocalTracks();

        await this.pc.setLocalDescription();
        this.emitLocalDescription();
      } else {
        this.adoptTransceivers();
        this.applyLocalTracks();
      }
    } catch (error) {
      this.isSettingRemoteAnswerPending = false;
      log.error(`failed to apply remote ${description.type}: ${describeError(error)}`);
      this.events.emit('error', {
        message: 'Could not agree on connection settings with your peer.',
        detail: describeError(error),
        fatal: false,
      });
    }
  }

  /**
   * Add a remote ICE candidate.
   *
   * Candidates routinely arrive before the description they belong to — the
   * peer starts gathering the moment it calls setLocalDescription, and those
   * candidates can overtake the SDP on the wire. Buffering until a remote
   * description exists is what makes the arrival order irrelevant.
   */
  async addRemoteCandidate(candidate: IceCandidatePayload | null): Promise<void> {
    if (this.closed) return;

    if (candidate === null) {
      try {
        await this.pc.addIceCandidate();
      } catch (error) {
        log.debug(`end-of-candidates rejected: ${describeError(error)}`);
      }
      return;
    }

    const init: RTCIceCandidateInit = {
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex,
      ...(candidate.usernameFragment ? { usernameFragment: candidate.usernameFragment } : {}),
    };

    if (!this.pc.remoteDescription) {
      this.pendingCandidates.push(init);
      log.debug(`buffered an ICE candidate (${this.pendingCandidates.length} waiting)`);
      return;
    }

    try {
      await this.pc.addIceCandidate(init);
    } catch (error) {
      // Expected and harmless when we deliberately ignored the offer these
      // candidates belong to.
      if (!this.ignoreOffer) {
        log.warn(`failed to add ICE candidate: ${describeError(error)}`);
      }
    }
  }

  private async flushPendingCandidates(): Promise<void> {
    if (this.pendingCandidates.length === 0) return;
    const queued = this.pendingCandidates;
    this.pendingCandidates = [];
    log.debug(`flushing ${queued.length} buffered ICE candidate(s)`);
    for (const candidate of queued) {
      try {
        await this.pc.addIceCandidate(candidate);
      } catch (error) {
        log.debug(`buffered candidate rejected: ${describeError(error)}`);
      }
    }
  }

  private emitLocalDescription(): void {
    const description = this.pc.localDescription;
    if (!description) return;
    if (description.type !== 'offer' && description.type !== 'answer') return;
    this.events.emit('local-description', { type: description.type, sdp: description.sdp });
  }

  // -------------------------------------------------------------------------
  // Transceivers and local media
  // -------------------------------------------------------------------------

  /**
   * Learn the transceivers the browser created for us from a remote offer.
   *
   * The two audio sections are distinguished by their order in the SDP, which
   * is the only thing that identifies them — a transceiver carries no label.
   * The offerer always emits microphone first, screen audio second.
   */
  private adoptTransceivers(): void {
    const audio: RTCRtpTransceiver[] = [];

    for (const transceiver of this.pc.getTransceivers()) {
      const kind = transceiver.receiver.track?.kind ?? transceiver.sender.track?.kind;
      if (kind === 'audio') audio.push(transceiver);
      if (kind === 'video' && !this.videoTransceiver) this.videoTransceiver = transceiver;
    }

    this.micTransceiver ??= audio[0] ?? null;
    this.screenAudioTransceiver ??= audio[1] ?? null;
  }

  private openSendDirections(): void {
    for (const transceiver of [this.micTransceiver, this.screenAudioTransceiver, this.videoTransceiver]) {
      if (!transceiver || transceiver.currentDirection === null) {
        // Not yet negotiated; setting direction is still valid and takes
        // effect in the answer we are about to build.
      }
      if (transceiver && transceiver.direction !== 'sendrecv') {
        transceiver.direction = 'sendrecv';
      }
    }
  }

  /** Push whatever local tracks exist onto their senders. */
  private applyLocalTracks(): void {
    void this.setSenderTrack('mic', this.localTracks.mic);
    void this.setSenderTrack('video', this.localTracks.video);
    void this.setSenderTrack('screenAudio', this.localTracks.screenAudio);
  }

  private transceiverFor(slot: TrackSlot): RTCRtpTransceiver | null {
    if (slot === 'mic') return this.micTransceiver;
    if (slot === 'screenAudio') return this.screenAudioTransceiver;
    return this.videoTransceiver;
  }

  private async setSenderTrack(slot: TrackSlot, track: MediaStreamTrack | null): Promise<void> {
    const transceiver = this.transceiverFor(slot);
    if (!transceiver) return; // Not negotiated yet; applyLocalTracks will retry.

    try {
      // replaceTrack is the reason media toggling here is instant: swapping the
      // track on an already-negotiated sender does not require a new
      // offer/answer exchange.
      await transceiver.sender.replaceTrack(track);
    } catch (error) {
      log.warn(`could not replace the ${slot} track: ${describeError(error)}`);
    }
  }

  /**
   * Attach or detach a local track. Passing null stops sending that kind.
   * Safe to call before the connection is negotiated.
   *
   * `source` applies to video only and says whether the track is a camera or a
   * screen capture. Both feed the same pre-negotiated sender, so switching
   * between them is a `replaceTrack()` and costs no renegotiation — which is
   * exactly why screen sharing is cheap in this design.
   */
  async setLocalTrack(
    slot: TrackSlot,
    track: MediaStreamTrack | null,
    source: VideoSource = null,
  ): Promise<void> {
    if (this.closed) return;
    this.localTracks[slot] = track;
    if (slot === 'video') this.videoSource = track ? source : null;
    await this.setSenderTrack(slot, track);
    this.broadcastMediaState();
  }

  /** Tell the peer which of our tracks are live, over the DataChannel. */
  broadcastMediaState(force = false): void {
    const videoLive = isLive(this.localTracks.video);
    const sharing = videoLive && this.videoSource === 'screen';
    const state: MediaState = {
      audio: isLive(this.localTracks.mic),
      video: videoLive,
      screen: sharing,
      screenAudio: sharing && isLive(this.localTracks.screenAudio),
    };

    if (
      !force &&
      this.lastSentMediaState &&
      this.lastSentMediaState.audio === state.audio &&
      this.lastSentMediaState.video === state.video &&
      this.lastSentMediaState.screen === state.screen &&
      this.lastSentMediaState.screenAudio === state.screenAudio
    ) {
      return;
    }

    if (this.sendData(mediaStateMessage(state))) {
      this.lastSentMediaState = state;
    }
  }

  private deriveRemoteMediaState(): MediaState {
    // Fallback view, from RTP flow alone. The peer's explicit media-state
    // message is authoritative when the DataChannel is up.
    const audio = this.remoteStream.getAudioTracks().some((track) => !track.muted && track.readyState === 'live');
    const video = this.remoteStream.getVideoTracks().some((track) => !track.muted && track.readyState === 'live');
    // Nothing in the RTP flow says whether a video track is a camera or a
    // screen, so carry forward whatever the peer last told us over the data
    // channel rather than guessing wrong and un-letterboxing their screen.
    return {
      audio,
      video,
      screen: video && this.remoteScreenShare,
      screenAudio: video && this.remoteScreenShare && this.remoteScreenAudio,
    };
  }

  // -------------------------------------------------------------------------
  // Data channel
  // -------------------------------------------------------------------------

  private createDataChannel(): void {
    try {
      // Ordered + reliable (the defaults): chat that arrives scrambled or with
      // gaps would be worse than chat that arrives a few ms later.
      const channel = this.pc.createDataChannel('p2p-chat', { ordered: true });
      this.attachDataChannel(channel);
    } catch (error) {
      log.error(`could not create the data channel: ${describeError(error)}`);
    }
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    this.dataChannel = channel;
    channel.binaryType = 'arraybuffer';
    this.events.emit('data-state', this.dataChannelState);

    channel.onopen = () => {
      log.info('data channel open — chat is now peer-to-peer');
      this.events.emit('data-state', 'open');
      this.broadcastMediaState(true);
    };

    channel.onclose = () => {
      log.info('data channel closed');
      this.events.emit('data-state', 'closed');
    };

    channel.onerror = (event) => {
      const error = (event as RTCErrorEvent).error;
      // A channel error during teardown is normal and not worth alarming
      // anyone about.
      if (this.closed) return;
      log.warn(`data channel error: ${error?.message ?? 'unknown'}`);
    };

    channel.onmessage = (event) => {
      const message = decodeDataMessage(event.data);
      if (!message) {
        log.debug('discarded an unrecognised data channel frame');
        return;
      }

      if (message.kind === 'chat') {
        this.events.emit('chat', {
          id: message.id,
          author: 'peer',
          text: message.text,
          ts: message.ts,
        });
        return;
      }

      this.remoteScreenShare = message.screen;
      this.remoteScreenAudio = message.screenAudio;
      this.events.emit('remote-media-state', {
        audio: message.audio,
        video: message.video,
        screen: message.screen,
        screenAudio: message.screenAudio,
      });
    };
  }

  /**
   * Send a chat message to the peer. Returns the local echo, or null when the
   * channel is not open (the caller surfaces that as an undeliverable message).
   */
  sendChat(rawText: string): ChatMessage | null {
    const text = sanitizeChatText(rawText).trim();
    if (text.length === 0) return null;

    const message: ChatMessage = {
      id: crypto.randomUUID(),
      author: 'you',
      text,
      ts: Date.now(),
    };

    const delivered = this.sendData({ kind: 'chat', id: message.id, text, ts: message.ts });
    return delivered ? message : null;
  }

  private sendData(message: Parameters<typeof encodeDataMessage>[0]): boolean {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') return false;
    try {
      this.dataChannel.send(encodeDataMessage(message));
      return true;
    } catch (error) {
      log.warn(`data channel send failed: ${describeError(error)}`);
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Recovery
  // -------------------------------------------------------------------------

  private scheduleDisconnectEscalation(): void {
    this.clearDisconnectTimer();
    this.disconnectTimer = window.setTimeout(() => {
      this.disconnectTimer = null;
      if (this.closed) return;
      if (this.pc.connectionState === 'disconnected') {
        void this.attemptIceRestart('still disconnected after the grace period');
      }
    }, DISCONNECT_GRACE_MS);
  }

  private clearDisconnectTimer(): void {
    if (this.disconnectTimer !== null) {
      window.clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }

  /**
   * Re-gather candidates and renegotiate over the existing connection.
   *
   * Only the impolite peer initiates. If both restarted simultaneously the
   * result would be glare on top of an already-broken connection; letting one
   * side own recovery keeps it deterministic. `restartIce()` triggers
   * `negotiationneeded`, so the offer goes out through the normal path.
   */
  private async attemptIceRestart(reason: string): Promise<void> {
    if (this.closed) return;
    if (this.polite) {
      log.info(`${reason}; waiting for the peer to restart ICE`);
      return;
    }
    if (this.iceRestartCount >= MAX_ICE_RESTARTS) {
      log.error(`${reason}; no ICE restarts left`);
      this.events.emit('error', {
        message:
          'Lost the connection to your peer and could not re-establish it. ' +
          'This usually means a network on one side is blocking direct connections — a TURN server would fix it.',
        detail: `${reason}; ${this.iceRestartCount} restart attempt(s) made`,
        fatal: true,
      });
      return;
    }

    this.iceRestartCount += 1;
    log.warn(`${reason}; restarting ICE (attempt ${this.iceRestartCount}/${MAX_ICE_RESTARTS})`);

    try {
      this.pc.restartIce();
    } catch (error) {
      log.error(`ICE restart failed: ${describeError(error)}`);
    }
  }

  // -------------------------------------------------------------------------
  // Stats
  // -------------------------------------------------------------------------

  private startStats(): void {
    if (this.statsTimer !== null) return;
    this.statsReader.reset();
    const tick = async () => {
      if (this.closed) return;
      const stats = await this.statsReader.read();
      if (!this.closed) this.events.emit('stats', stats);
    };
    void tick();
    this.statsTimer = window.setInterval(() => void tick(), STATS_INTERVAL_MS);
  }

  private stopStats(): void {
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  // -------------------------------------------------------------------------
  // Teardown
  // -------------------------------------------------------------------------

  /**
   * Close the connection and release everything it holds.
   *
   * Handlers are detached before `pc.close()` because closing synchronously
   * fires state-change events, and those would otherwise reach React state
   * setters for a session that no longer exists.
   *
   * Local tracks are *not* stopped here — the session does not own them. The
   * caller does, and stops them explicitly (see useCall.teardown).
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;

    this.stopStats();
    this.clearDisconnectTimer();

    if (this.dataChannel) {
      this.dataChannel.onopen = null;
      this.dataChannel.onclose = null;
      this.dataChannel.onerror = null;
      this.dataChannel.onmessage = null;
      try {
        this.dataChannel.close();
      } catch {
        /* already closing */
      }
      this.dataChannel = null;
    }

    this.pc.onnegotiationneeded = null;
    this.pc.onicecandidate = null;
    this.pc.ontrack = null;
    this.pc.ondatachannel = null;
    this.pc.onconnectionstatechange = null;
    this.pc.oniceconnectionstatechange = null;
    this.pc.onicegatheringstatechange = null;
    this.pc.onsignalingstatechange = null;
    this.pc.onicecandidateerror = null;

    for (const track of this.remoteStream.getTracks()) {
      track.onmute = null;
      track.onunmute = null;
      track.onended = null;
      this.remoteStream.removeTrack(track);
    }

    try {
      this.pc.close();
    } catch (error) {
      log.debug(`close() threw: ${describeError(error)}`);
    }

    this.events.removeAll();
    log.info('peer connection closed');
  }
}

function isLive(track: MediaStreamTrack | null): boolean {
  return track !== null && track.readyState === 'live' && track.enabled;
}
