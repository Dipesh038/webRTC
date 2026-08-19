import type { AppError } from '../types';
import { debugEnabled } from '../services/logger';
import { CloseIcon, WarningIcon } from './Icons';

interface ErrorNoticeProps {
  error: AppError;
  onDismiss: () => void;
  /** Recovery action, e.g. "Back to start" for a room that no longer exists. */
  action?: { label: string; onClick: () => void };
}

/**
 * User-facing error surface.
 *
 * The `detail` field — DOMException names, HTTP statuses, SDP failures — is
 * shown only in debug mode. In normal use it is noise that makes people think
 * the app is broken in a way they caused; the actionable sentence is the one
 * written into `message`.
 */
export function ErrorNotice({ error, onDismiss, action }: ErrorNoticeProps) {
  return (
    <div className={`notice notice--${error.fatal ? 'error' : 'warn'}`} role="alert">
      <span className="notice__icon" aria-hidden="true">
        <WarningIcon size={18} />
      </span>

      <div className="notice__body">
        <p className="notice__message">{error.message}</p>
        {debugEnabled && error.detail ? <p className="notice__detail">{error.detail}</p> : null}
        {action ? (
          <button type="button" className="text-button notice__action" onClick={action.onClick}>
            {action.label}
          </button>
        ) : null}
      </div>

      {!error.fatal ? (
        <button type="button" className="icon-button notice__dismiss" onClick={onDismiss} aria-label="Dismiss">
          <CloseIcon size={16} />
        </button>
      ) : null}
    </div>
  );
}
