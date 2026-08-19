import {
  CameraIcon,
  CameraOffIcon,
  ChatIcon,
  HangUpIcon,
  MicIcon,
  MicOffIcon,
  ScreenShareIcon,
  ScreenShareOffIcon,
  SpeakerIcon,
  SpeakerOffIcon,
  TerminalIcon,
} from './Icons';

interface ControlBarProps {
  micOn: boolean;
  camOn: boolean;
  screenOn: boolean;
  micBusy: boolean;
  camBusy: boolean;
  screenBusy: boolean;
  screenShareSupported: boolean;
  screenShareUnavailableReason: string | null;
  /** True only while a share is running that actually carries audio. */
  screenAudioAvailable: boolean;
  screenAudioOn: boolean;
  chatOpen: boolean;
  unreadCount: number;
  debugOpen: boolean;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleScreenShare: () => void;
  onToggleScreenAudio: () => void;
  onToggleChat: () => void;
  onToggleDebug: () => void;
  onEndCall: () => void;
}

/**
 * The call controls.
 *
 * `aria-pressed` rather than an on/off label in the accessible name: the
 * button's job ("Microphone") stays constant while its state changes, which is
 * what assistive technology expects from a toggle.
 */
export function ControlBar({
  micOn,
  camOn,
  screenOn,
  micBusy,
  camBusy,
  screenBusy,
  screenShareSupported,
  screenShareUnavailableReason,
  screenAudioAvailable,
  screenAudioOn,
  chatOpen,
  unreadCount,
  debugOpen,
  onToggleMic,
  onToggleCam,
  onToggleScreenShare,
  onToggleScreenAudio,
  onToggleChat,
  onToggleDebug,
  onEndCall,
}: ControlBarProps) {
  return (
    <div className="control-bar" role="toolbar" aria-label="Call controls">
      <button
        type="button"
        className={`control control--toggle${micOn ? ' is-active' : ''}`}
        onClick={onToggleMic}
        disabled={micBusy}
        aria-pressed={micOn}
        aria-label="Microphone"
        title={micOn ? 'Turn microphone off' : 'Turn microphone on'}
      >
        {micOn ? <MicIcon /> : <MicOffIcon />}
        <span className="control__text">{micOn ? 'Mic on' : 'Mic off'}</span>
      </button>

      <button
        type="button"
        className={`control control--toggle${camOn ? ' is-active' : ''}`}
        onClick={onToggleCam}
        disabled={camBusy || screenBusy}
        aria-pressed={camOn}
        aria-label="Camera"
        title={
          screenOn
            ? 'Switch back to your camera (this stops screen sharing)'
            : camOn
              ? 'Turn camera off'
              : 'Turn camera on'
        }
      >
        {camOn ? <CameraIcon /> : <CameraOffIcon />}
        <span className="control__text">{camOn ? 'Camera on' : 'Camera off'}</span>
      </button>

      {/* Always rendered, even where getDisplayMedia does not exist. Hiding it
          made phone users think the feature was broken; showing it and
          explaining on tap is the kinder failure. It is not `disabled`,
          because a disabled button cannot be tapped to reveal the reason. */}
      <button
        type="button"
        className={`control control--toggle${screenOn ? ' is-sharing' : ''}${
          screenShareSupported ? '' : ' is-unavailable'
        }`}
        onClick={onToggleScreenShare}
        disabled={screenShareSupported && (screenBusy || camBusy)}
        aria-pressed={screenShareSupported ? screenOn : undefined}
        /* Deliberately not `aria-disabled`: the control is not inert — pressing
           it explains why sharing is unavailable, which is its whole purpose
           here. Marking it disabled would tell assistive tech to skip the one
           affordance that answers the user's question. */
        aria-label={screenShareSupported ? 'Share screen' : 'Share screen (unavailable — press for details)'}
        title={
          screenShareUnavailableReason ??
          (screenOn ? 'Stop sharing your screen' : 'Share a screen, window or tab')
        }
      >
        {screenOn ? <ScreenShareOffIcon /> : <ScreenShareIcon />}
        <span className="control__text">{screenOn ? 'Stop sharing' : 'Share'}</span>
      </button>

      {/* Only meaningful while a share is running *and* the user opted into
          sharing audio at the picker, so it appears with the share rather than
          sitting there permanently disabled. */}
      {screenAudioAvailable ? (
        <button
          type="button"
          className={`control control--toggle${screenAudioOn ? ' is-sharing' : ''}`}
          onClick={onToggleScreenAudio}
          aria-pressed={screenAudioOn}
          aria-label="Shared audio"
          title={screenAudioOn ? 'Mute the audio from your shared screen' : 'Unmute the audio from your shared screen'}
        >
          {screenAudioOn ? <SpeakerIcon /> : <SpeakerOffIcon />}
          <span className="control__text">{screenAudioOn ? 'Audio on' : 'Audio muted'}</span>
        </button>
      ) : null}

      <button
        type="button"
        className={`control control--toggle${chatOpen ? ' is-active' : ''}`}
        onClick={onToggleChat}
        aria-pressed={chatOpen}
        aria-label="Chat"
        title="Toggle the peer-to-peer chat panel"
      >
        <span className="control__icon-wrap">
          <ChatIcon />
          {unreadCount > 0 && !chatOpen ? (
            <span className="control__badge" aria-hidden="true">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          ) : null}
        </span>
        <span className="control__text">
          Chat
          {unreadCount > 0 && !chatOpen ? (
            <span className="sr-only">, {unreadCount} unread message{unreadCount === 1 ? '' : 's'}</span>
          ) : null}
        </span>
      </button>

      <button
        type="button"
        className={`control control--toggle control--subtle${debugOpen ? ' is-active' : ''}`}
        onClick={onToggleDebug}
        aria-pressed={debugOpen}
        aria-label="Connection details"
        title="Show WebRTC connection details"
      >
        <TerminalIcon />
        <span className="control__text">Details</span>
      </button>

      <button
        type="button"
        className="control control--danger"
        onClick={onEndCall}
        aria-label="End call"
        title="End the call and leave the room"
      >
        <HangUpIcon />
        <span className="control__text">End call</span>
      </button>
    </div>
  );
}
