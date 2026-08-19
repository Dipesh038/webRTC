import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ROOM_ID_LENGTH, isValidRoomId, normalizeRoomId, type ServerMessage } from '@shared/protocol';
import { useSignaling } from '../hooks/SignalingProvider';
import { roomPath } from '../router';
import { checkBrowserSupport } from '../services/env';
import { ArrowRightIcon, PlusIcon, ShieldIcon } from '../components/Icons';
import { ErrorNotice } from '../components/ErrorNotice';
import type { AppError } from '../types';

interface LandingProps {
  navigate: (to: string) => void;
  /** Prefilled when the user landed on a malformed /room/... link. */
  initialRoomId?: string;
  initialError?: AppError | null;
}

/**
 * Entry screen: create a room, or join one by code.
 *
 * Room creation goes over the same long-lived signaling socket the room page
 * will use. The server allocates the ID, replies with `room-created`, and we
 * navigate — no separate HTTP round trip, and no window where the room exists
 * but nobody is in it.
 */
export function Landing({ navigate, initialRoomId = '', initialError = null }: LandingProps) {
  const { client, status } = useSignaling();
  const [code, setCode] = useState(initialRoomId);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<AppError | null>(initialError);
  const support = useRef(checkBrowserSupport()).current;
  const creatingRef = useRef(false);

  useEffect(() => {
    const off = client.events.on('message', (message: ServerMessage) => {
      if (message.type === 'room-created') {
        creatingRef.current = false;
        setCreating(false);
        navigate(roomPath(message.roomId));
        return;
      }
      if (message.type === 'error' && creatingRef.current) {
        creatingRef.current = false;
        setCreating(false);
        setError({ code: message.code, message: message.message, fatal: false });
      }
    });
    return off;
  }, [client, navigate]);

  const createRoom = useCallback(() => {
    if (creatingRef.current) return;
    setError(null);
    creatingRef.current = true;
    setCreating(true);
    client.createRoom();
  }, [client]);

  const joinRoom = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const roomId = normalizeRoomId(code);
      if (!isValidRoomId(roomId)) {
        setError({
          code: 'INVALID_ROOM_ID',
          message: `Room codes are ${ROOM_ID_LENGTH} characters long. Check the code and try again.`,
          fatal: false,
        });
        return;
      }
      setError(null);
      navigate(roomPath(roomId));
    },
    [code, navigate],
  );

  const offline = status === 'error' || status === 'reconnecting';

  return (
    <main className="landing">
      <div className="landing__inner">
        <header className="landing__header">
          <div className="brand brand--large">
            <span className="brand__mark" aria-hidden="true" />
            <span className="brand__name">WebRTC P2P</span>
          </div>
          <h1 className="landing__title">Create a private peer connection</h1>
          <p className="landing__lede">
            Video, audio and chat that travel directly between two browsers. The server here only introduces the
            two of you — once you are connected it drops out of the path entirely.
          </p>
        </header>

        {!support.supported ? (
          <ErrorNotice
            error={{
              code: 'UNSUPPORTED_BROWSER',
              message: support.reason ?? 'This browser cannot run WebRTC.',
              fatal: true,
            }}
            onDismiss={() => undefined}
          />
        ) : null}

        {support.supported && !support.secureContext ? (
          <div className="notice notice--warn" role="status">
            <div className="notice__body">
              <p className="notice__message">
                This page is not on a secure origin, so the browser will block camera and microphone access. Use
                <code> localhost</code> or serve the app over HTTPS. Text chat over the data channel still works.
              </p>
            </div>
          </div>
        ) : null}

        {error ? <ErrorNotice error={error} onDismiss={() => setError(null)} /> : null}

        <div className="landing__actions">
          <section className="card card--action">
            <h2 className="card__title">Start a call</h2>
            <p className="card__text">Generate a room and share the link with one other person.</p>
            <button
              type="button"
              className="button button--primary button--block"
              onClick={createRoom}
              disabled={creating || !support.supported || offline}
            >
              <PlusIcon size={18} />
              <span>{creating ? 'Creating room…' : 'Create Room'}</span>
            </button>
          </section>

          <section className="card card--action">
            <h2 className="card__title">Join a call</h2>
            <p className="card__text">Enter the {ROOM_ID_LENGTH}-character code you were given.</p>
            <form className="join-form" onSubmit={joinRoom}>
              <label className="sr-only" htmlFor="room-code">
                Room code
              </label>
              <input
                id="room-code"
                className="input input--code"
                value={code}
                // Normalising as the user types means a pasted invite URL, a
                // lowercase code, or one with stray spaces all resolve.
                onChange={(event) => setCode(normalizeRoomId(event.target.value))}
                placeholder="ABC123"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                inputMode="text"
                maxLength={ROOM_ID_LENGTH}
                aria-describedby="room-code-hint"
              />
              <button
                type="submit"
                className="button button--secondary"
                disabled={code.length !== ROOM_ID_LENGTH || !support.supported}
              >
                <span>Join Room</span>
                <ArrowRightIcon size={18} />
              </button>
            </form>
            <p id="room-code-hint" className="card__hint">
              Codes use digits and uppercase letters, minus the ones that look alike.
            </p>
          </section>
        </div>

        <footer className="landing__footer">
          <p className="landing__note">
            <ShieldIcon size={15} />
            <span>
              WebRTC encrypts media with DTLS-SRTP and the data channel with DTLS, so neither the signaling server
              nor a TURN relay can read your call. Both sides can still see that a call happened.
            </span>
          </p>
          <p className={`landing__signaling landing__signaling--${status}`}>
            Signaling server: <strong>{status}</strong>
          </p>
        </footer>
      </div>
    </main>
  );
}
