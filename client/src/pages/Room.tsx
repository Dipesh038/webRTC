import { useCallback, useEffect, useState } from 'react';
import { useCall } from '../hooks/useCall';
import { useSignaling } from '../hooks/SignalingProvider';
import { PATH_SHORT_LABEL } from '../services/stats';
import { StatusBadge } from '../components/StatusBadge';
import { VideoTile } from '../components/VideoTile';
import { ControlBar } from '../components/ControlBar';
import { ChatPanel } from '../components/ChatPanel';
import { DebugPanel } from '../components/DebugPanel';
import { ErrorNotice } from '../components/ErrorNotice';
import { InvitePanel } from '../components/InvitePanel';

interface RoomProps {
  roomId: string;
  navigate: (to: string) => void;
}

export function Room({ roomId, navigate }: RoomProps) {
  const { latencyMs } = useSignaling();
  const goHome = useCallback(() => navigate('/'), [navigate]);
  const call = useCall(roomId, goHome);

  const [chatOpen, setChatOpen] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);

  // Keyboard shortcuts, the way a call app is actually used. Suppressed while
  // the user is typing so "m" in a chat message does not mute them.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable === true;
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        void call.toggleMic();
      } else if (event.key === 'v' || event.key === 'V') {
        event.preventDefault();
        void call.toggleCam();
      } else if (event.key === 'c' || event.key === 'C') {
        event.preventDefault();
        setChatOpen((open) => !open);
      } else if (event.key === 's' || event.key === 'S') {
        event.preventDefault();
        void call.toggleScreenShare();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [call]);

  const waitingForPeer = call.roomStatus === 'waiting-for-peer';
  const fatal = call.error?.fatal === true;

  return (
    <div className={`room${chatOpen ? ' room--chat-open' : ''}`}>
      <header className="room__header">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true" />
          <span className="brand__name">WebRTC P2P</span>
          <span className="room__id" title="Room ID">
            {roomId}
          </span>
        </div>

        <StatusBadge
          status={call.callStatus}
          detail={call.stats.path === 'unknown' ? null : PATH_SHORT_LABEL[call.stats.path]}
        />
      </header>

      <main className="room__main">
        {call.error ? (
          <ErrorNotice
            error={call.error}
            onDismiss={call.dismissError}
            {...(fatal ? { action: { label: 'Back to start', onClick: goHome } } : {})}
          />
        ) : null}

        {call.remoteMedia.screen ? (
          <div className="notice notice--info" role="status">
            <div className="notice__body">
              <p className="notice__message">
                Your peer is sharing their screen
                {call.remoteMedia.screenAudio ? ', with audio' : ' (no audio)'}. Use the expand control on the
                tile for full screen.
              </p>
            </div>
          </div>
        ) : null}

        {call.stats.path === 'relayed' ? (
          <div className="notice notice--info" role="status">
            <div className="notice__body">
              <p className="notice__message">
                No direct path was available, so this call is being relayed through a TURN server. It is still
                encrypted end to end, but it is no longer strictly peer-to-peer.
              </p>
            </div>
          </div>
        ) : null}

        <section className="stage" aria-label="Video">
          <VideoTile
            stream={call.remoteStream}
            label={call.remoteMedia.screen ? 'Peer · sharing screen' : 'Peer'}
            muted={false}
            hasVideo={call.remoteMedia.video && call.remoteStream !== null}
            hasAudio={call.remoteMedia.audio}
            isScreen={call.remoteMedia.screen}
            hasScreenAudio={call.remoteMedia.screenAudio}
            placeholder={waitingForPeer ? 'Waiting for someone to join' : 'Peer camera is off'}
          />

          <VideoTile
            stream={call.localStream}
            label={call.screenOn ? 'You · sharing screen' : 'You'}
            muted
            mirrored
            isLocal
            hasVideo={call.camOn || call.screenOn}
            hasAudio={call.micOn}
            isScreen={call.screenOn}
            hasScreenAudio={call.screenAudioAvailable && call.screenAudioOn}
            revision={call.localRevision}
            placeholder="Your camera is off"
          />
        </section>

        {waitingForPeer ? (
          <section className="waiting" aria-live="polite">
            <h2 className="waiting__title">Waiting for your peer</h2>
            <p className="waiting__text">
              Share this room with one other person. The connection is established the moment they arrive.
            </p>
            <InvitePanel roomId={roomId} compact />
          </section>
        ) : null}
      </main>

      <footer className="room__footer">
        <ControlBar
          micOn={call.micOn}
          camOn={call.camOn}
          screenOn={call.screenOn}
          micBusy={call.micBusy}
          camBusy={call.camBusy}
          screenBusy={call.screenBusy}
          screenShareSupported={call.screenShareSupported}
          screenShareUnavailableReason={call.screenShareUnavailableReason}
          screenAudioAvailable={call.screenAudioAvailable}
          screenAudioOn={call.screenAudioOn}
          chatOpen={chatOpen}
          unreadCount={call.unreadCount}
          debugOpen={debugOpen}
          onToggleMic={() => void call.toggleMic()}
          onToggleCam={() => void call.toggleCam()}
          onToggleScreenShare={() => void call.toggleScreenShare()}
          onToggleScreenAudio={call.toggleScreenAudio}
          onToggleChat={() => setChatOpen((open) => !open)}
          onToggleDebug={() => setDebugOpen((open) => !open)}
          onEndCall={call.endCall}
        />
      </footer>

      {chatOpen ? (
        <ChatPanel
          messages={call.messages}
          dataChannelState={call.dataChannelState}
          onSend={call.sendChat}
          onClose={() => setChatOpen(false)}
          onRead={call.markChatRead}
        />
      ) : null}

      <DebugPanel
        open={debugOpen}
        onClose={() => setDebugOpen(false)}
        signalingStatus={call.signalingStatus}
        signalingLatencyMs={latencyMs}
        peerConnectionState={call.peerConnectionState}
        iceConnectionState={call.iceConnectionState}
        iceGatheringState={call.iceGatheringState}
        dataChannelState={call.dataChannelState}
        polite={call.polite}
        stats={call.stats}
        iceInfo={call.iceInfo}
        roomId={roomId}
      />
    </div>
  );
}
