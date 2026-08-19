import { useClipboard } from '../hooks/useClipboard';
import { roomUrl } from '../router';
import { CheckIcon, CopyIcon, LinkIcon } from './Icons';

interface InvitePanelProps {
  roomId: string;
  compact?: boolean;
}

/**
 * Room code plus invite link.
 *
 * Both are offered because they serve different situations: the link is a
 * single click when you can paste it somewhere, and the six-character code is
 * what works when you are reading it out over the phone — which is why the
 * alphabet excludes characters that sound or look alike.
 */
export function InvitePanel({ roomId, compact = false }: InvitePanelProps) {
  const link = roomUrl(roomId);
  const codeClipboard = useClipboard();
  const linkClipboard = useClipboard();

  return (
    <div className={`invite${compact ? ' invite--compact' : ''}`}>
      <div className="invite__row">
        <div className="invite__field">
          <span className="invite__label">Room ID</span>
          <output className="invite__code" aria-label={`Room ID ${roomId.split('').join(' ')}`}>
            {roomId}
          </output>
        </div>
        <button
          type="button"
          className="button button--ghost invite__button"
          onClick={() => void codeClipboard.copy(roomId)}
        >
          {codeClipboard.copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
          <span>{codeClipboard.copied ? 'Copied' : 'Copy code'}</span>
        </button>
      </div>

      <div className="invite__row">
        <div className="invite__field invite__field--grow">
          <span className="invite__label">Invite link</span>
          <span className="invite__link" title={link}>
            {link}
          </span>
        </div>
        <button
          type="button"
          className="button button--primary invite__button"
          onClick={() => void linkClipboard.copy(link)}
        >
          {linkClipboard.copied ? <CheckIcon size={16} /> : <LinkIcon size={16} />}
          <span>{linkClipboard.copied ? 'Copied' : 'Copy invite link'}</span>
        </button>
      </div>

      {codeClipboard.failed || linkClipboard.failed ? (
        <p className="invite__hint invite__hint--warn">
          Your browser blocked clipboard access — select the text above and copy it manually.
        </p>
      ) : (
        <p className="invite__hint">
          Send this to one other person. A room holds exactly two participants.
        </p>
      )}
    </div>
  );
}
