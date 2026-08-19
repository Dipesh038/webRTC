import type { CallStatus } from '../types';
import { CALL_STATUS_LABEL } from '../hooks/useCall';

/**
 * The single connection indicator in the header.
 *
 * Colour is never the only signal: each state also has distinct text, and the
 * live region announces changes to screen readers. A user who cannot
 * distinguish the green and amber dots still gets "Connected" versus
 * "Reconnecting…".
 */

type Tone = 'idle' | 'pending' | 'good' | 'warn' | 'bad';

const TONE_BY_STATUS: Record<CallStatus, Tone> = {
  initialising: 'pending',
  'waiting-for-peer': 'idle',
  connecting: 'pending',
  connected: 'good',
  reconnecting: 'warn',
  disconnected: 'warn',
  failed: 'bad',
  ended: 'idle',
};

interface StatusBadgeProps {
  status: CallStatus;
  /** Short path summary from getStats, e.g. "P2P" or "TURN". */
  detail?: string | null;
}

export function StatusBadge({ status, detail }: StatusBadgeProps) {
  const tone = TONE_BY_STATUS[status];
  const pulsing = tone === 'pending' || tone === 'warn';

  return (
    <div className={`status-badge status-badge--${tone}`} role="status" aria-live="polite">
      <span className={`status-dot${pulsing ? ' status-dot--pulse' : ''}`} aria-hidden="true" />
      <span className="status-badge__label">{CALL_STATUS_LABEL[status]}</span>
      {detail && status === 'connected' ? <span className="status-badge__detail">{detail}</span> : null}
    </div>
  );
}
