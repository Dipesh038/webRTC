import { useMemo } from 'react';
import type { ConnectionStats, SignalingStatus } from '../types';
import type { DataChannelState } from '../services/webrtc';
import type { IceInfo } from '../hooks/useCall';
import { PATH_LABEL } from '../services/stats';
import { useLogEntries } from '../hooks/useLogEntries';
import { clearLog, debugEnabled, type LogEntry } from '../services/logger';
import { CloseIcon } from './Icons';

interface DebugPanelProps {
  open: boolean;
  onClose: () => void;
  signalingStatus: SignalingStatus;
  signalingLatencyMs: number | null;
  peerConnectionState: RTCPeerConnectionState;
  iceConnectionState: RTCIceConnectionState;
  iceGatheringState: RTCIceGathererState;
  dataChannelState: DataChannelState;
  polite: boolean | null;
  stats: ConnectionStats;
  iceInfo: IceInfo | null;
  roomId: string;
}

/**
 * Developer panel.
 *
 * The point of separating "Signaling" from "WebRTC" at the top is that people
 * routinely conflate them. Signaling connected + WebRTC failed means the two
 * browsers found each other's details but could not build a path — usually a
 * missing TURN server. WebRTC connected + signaling dropped means the call is
 * fine and the server simply stopped being needed.
 *
 * What is shown is limited on purpose. ICE candidate strings and SDP contain
 * local IP addresses and network topology; they are logged nowhere and shown
 * nowhere. Candidate *types* (host / srflx / relay) answer the useful question
 * without leaking the address itself.
 */
export function DebugPanel({
  open,
  onClose,
  signalingStatus,
  signalingLatencyMs,
  peerConnectionState,
  iceConnectionState,
  iceGatheringState,
  dataChannelState,
  polite,
  stats,
  iceInfo,
  roomId,
}: DebugPanelProps) {
  const entries = useLogEntries(open);

  const rows = useMemo(
    () => [
      { label: 'Room', value: roomId, tone: 'neutral' as const },
      { label: 'Signaling', value: formatSignaling(signalingStatus, signalingLatencyMs), tone: tone(signalingStatus === 'connected') },
      { label: 'WebRTC', value: peerConnectionState, tone: tone(peerConnectionState === 'connected', peerConnectionState === 'failed') },
      { label: 'ICE', value: iceConnectionState, tone: tone(iceConnectionState === 'connected' || iceConnectionState === 'completed', iceConnectionState === 'failed') },
      { label: 'ICE gathering', value: iceGatheringState, tone: 'neutral' as const },
      { label: 'DataChannel', value: dataChannelState, tone: tone(dataChannelState === 'open') },
      { label: 'Negotiation role', value: polite === null ? '—' : polite ? 'polite' : 'impolite (initiator)', tone: 'neutral' as const },
      { label: 'Connection type', value: PATH_LABEL[stats.path], tone: stats.path === 'relayed' ? ('warn' as const) : tone(stats.path === 'direct' || stats.path === 'nat-traversal') },
      { label: 'Candidate pair', value: formatPair(stats), tone: 'neutral' as const },
      { label: 'Round trip', value: stats.roundTripMs === null ? '—' : `${stats.roundTripMs} ms`, tone: 'neutral' as const },
      { label: 'Throughput', value: formatThroughput(stats), tone: 'neutral' as const },
      { label: 'Remote video', value: stats.remoteVideoSize ? `${stats.remoteVideoSize.width}×${stats.remoteVideoSize.height}` : '—', tone: 'neutral' as const },
      { label: 'Packets lost', value: stats.packetsLost === null ? '—' : String(stats.packetsLost), tone: 'neutral' as const },
    ],
    [
      roomId,
      signalingStatus,
      signalingLatencyMs,
      peerConnectionState,
      iceConnectionState,
      iceGatheringState,
      dataChannelState,
      polite,
      stats,
    ],
  );

  if (!open) return null;

  return (
    <aside className="debug-panel" aria-label="Connection details">
      <header className="debug-panel__header">
        <div>
          <h2 className="debug-panel__title">Connection details</h2>
          <p className="debug-panel__subtitle">
            Signaling and the peer connection are independent — the first only helps establish the second.
          </p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close connection details">
          <CloseIcon size={18} />
        </button>
      </header>

      <dl className="debug-grid">
        {rows.map((row) => (
          <div className="debug-grid__row" key={row.label}>
            <dt>{row.label}</dt>
            <dd className={`debug-grid__value debug-grid__value--${row.tone}`}>{row.value}</dd>
          </div>
        ))}
      </dl>

      {iceInfo ? (
        <section className="debug-panel__section">
          <h3 className="debug-panel__section-title">ICE servers</h3>
          <ul className="debug-panel__list">
            {iceInfo.servers.map((server) => (
              <li key={server}>{server}</li>
            ))}
          </ul>
          {!iceInfo.turnConfigured ? (
            <p className="debug-panel__hint">
              No TURN server is configured. Connections will fail on networks that block direct peer-to-peer
              traffic — see the README on adding TURN.
            </p>
          ) : null}
          {iceInfo.forceRelay ? (
            <p className="debug-panel__hint debug-panel__hint--warn">
              FORCE_TURN_RELAY is enabled: every connection is being relayed on purpose.
            </p>
          ) : null}
          {iceInfo.degraded ? (
            <p className="debug-panel__hint debug-panel__hint--warn">
              The ICE configuration endpoint was unreachable; a public STUN fallback is in use.
            </p>
          ) : null}
        </section>
      ) : null}

      {debugEnabled ? (
        <section className="debug-panel__section debug-panel__section--log">
          <div className="debug-panel__section-head">
            <h3 className="debug-panel__section-title">Event log</h3>
            <button type="button" className="text-button" onClick={clearLog}>
              Clear
            </button>
          </div>
          <div className="debug-log">
            {entries.length === 0 ? (
              <p className="debug-panel__hint">No events recorded yet.</p>
            ) : (
              entries
                .slice()
                .reverse()
                .map((entry) => <LogRow key={entry.id} entry={entry} />)
            )}
          </div>
        </section>
      ) : (
        <p className="debug-panel__hint">
          Append <code>?debug=1</code> to the URL for the verbose event log and raw error detail.
        </p>
      )}
    </aside>
  );
}

function LogRow({ entry }: { entry: LogEntry }) {
  return (
    <div className={`debug-log__row debug-log__row--${entry.level}`}>
      <span className="debug-log__time">{new Date(entry.ts).toLocaleTimeString([], { hour12: false })}</span>
      <span className="debug-log__scope">{entry.scope}</span>
      <span className="debug-log__message">{entry.message}</span>
    </div>
  );
}

type Tone = 'neutral' | 'good' | 'warn' | 'bad';

function tone(good: boolean, bad = false): Tone {
  if (bad) return 'bad';
  return good ? 'good' : 'warn';
}

function formatSignaling(status: SignalingStatus, latency: number | null): string {
  if (status !== 'connected') return status;
  return latency === null ? 'connected' : `connected · ${latency} ms rtt`;
}

function formatPair(stats: ConnectionStats): string {
  if (!stats.localCandidateType || !stats.remoteCandidateType) return '—';
  const protocol = stats.protocol ? ` (${stats.protocol})` : '';
  return `${stats.localCandidateType} → ${stats.remoteCandidateType}${protocol}`;
}

function formatThroughput(stats: ConnectionStats): string {
  if (stats.outboundKbps === null && stats.inboundKbps === null) return '—';
  const up = stats.outboundKbps === null ? '—' : `${stats.outboundKbps} kbps`;
  const down = stats.inboundKbps === null ? '—' : `${stats.inboundKbps} kbps`;
  return `↑ ${up} · ↓ ${down}`;
}
