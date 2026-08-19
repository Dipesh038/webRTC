import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { CHAT_MAX_CHARS } from '@shared/protocol';
import type { ChatMessage } from '../types';
import type { DataChannelState } from '../services/webrtc';
import { CloseIcon, SendIcon } from './Icons';

interface ChatPanelProps {
  messages: ChatMessage[];
  dataChannelState: DataChannelState;
  onSend: (text: string) => boolean;
  onClose: () => void;
  onRead: () => void;
}

/**
 * Peer-to-peer chat over the WebRTC DataChannel.
 *
 * Message text is rendered as a React text node — never as HTML — so anything
 * the peer sends is escaped by construction. `sanitizeChatText` in
 * dataProtocol.ts has already stripped control and bidi characters on the way
 * in, so what lands here is inert.
 */
export function ChatPanel({ messages, dataChannelState, onSend, onClose, onRead }: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [sendFailed, setSendFailed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const ready = dataChannelState === 'open';

  // Mark read on mount and whenever new messages land while the panel is open.
  useEffect(() => {
    onRead();
  }, [messages.length, onRead]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // useLayoutEffect so the scroll happens in the same frame as the new message
  // paints — with useEffect you can catch a flash of the old scroll position.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages.length]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (text.length === 0) return;

    const delivered = onSend(text);
    if (delivered) {
      setDraft('');
      setSendFailed(false);
    } else {
      setSendFailed(true);
    }
  };

  return (
    <aside className="chat-panel" aria-label="Peer-to-peer chat">
      <header className="chat-panel__header">
        <div>
          <h2 className="chat-panel__title">Chat</h2>
          <p className="chat-panel__subtitle">
            {ready ? 'Direct over the WebRTC DataChannel' : 'Waiting for the data channel…'}
          </p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close chat">
          <CloseIcon size={18} />
        </button>
      </header>

      <div className="chat-panel__messages" ref={listRef} role="log" aria-live="polite" aria-relevant="additions">
        {messages.length === 0 ? (
          <p className="chat-panel__empty">
            {ready
              ? 'No messages yet. Anything you send goes straight to your peer — it never touches the signaling server.'
              : 'Chat becomes available once the peer connection is established.'}
          </p>
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              className={`chat-message chat-message--${message.author === 'you' ? 'self' : 'peer'}`}
            >
              <span className="chat-message__author">{message.author === 'you' ? 'You' : 'Peer'}</span>
              {/* Plain text node: no HTML is ever interpreted here. */}
              <p className="chat-message__text">{message.text}</p>
              <time className="chat-message__time" dateTime={new Date(message.ts).toISOString()}>
                {formatTime(message.ts)}
              </time>
            </div>
          ))
        )}
      </div>

      <form className="chat-panel__composer" onSubmit={submit}>
        <label className="sr-only" htmlFor="chat-input">
          Message
        </label>
        <textarea
          id="chat-input"
          ref={inputRef}
          className="chat-panel__input"
          value={draft}
          maxLength={CHAT_MAX_CHARS}
          rows={1}
          placeholder={ready ? 'Type a message…' : 'Not connected yet'}
          disabled={!ready}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends; Shift+Enter inserts a newline.
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submit(event);
            }
          }}
        />
        <button
          type="submit"
          className="chat-panel__send"
          disabled={!ready || draft.trim().length === 0}
          aria-label="Send message"
        >
          <SendIcon size={18} />
        </button>
      </form>

      {sendFailed ? (
        <p className="chat-panel__error" role="alert">
          That message could not be delivered — the data channel is not open.
        </p>
      ) : null}
    </aside>
  );
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
