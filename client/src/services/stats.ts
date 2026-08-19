/**
 * Reads `RTCPeerConnection.getStats()` and reduces it to the handful of
 * numbers a human actually wants: is this direct or relayed, how far away is
 * the peer, and how much bandwidth is moving.
 *
 * The important one is `path`. It is derived from the ICE candidate types of
 * the *selected* candidate pair, which is the only honest way to answer "is
 * this really peer-to-peer?":
 *
 *   host   — a local interface address. Same LAN, no NAT in between.
 *   srflx  — a server-reflexive address discovered via STUN. Direct across
 *            NAT: STUN told each peer how it looks from outside, and the two
 *            then talked to each other. Still peer-to-peer.
 *   prflx  — peer-reflexive, learned during connectivity checks. Also direct.
 *   relay  — allocated on a TURN server. NOT peer-to-peer: every packet is
 *            forwarded by the relay.
 *
 * If either side of the pair is a relay candidate, the traffic is relayed.
 */

import type { ConnectionPath, ConnectionStats } from '../types';
import { EMPTY_STATS } from '../types';

interface Sample {
  ts: number;
  bytesSent: number;
  bytesReceived: number;
}

export class StatsReader {
  private previous: Sample | null = null;

  constructor(private readonly pc: RTCPeerConnection) {}

  reset(): void {
    this.previous = null;
  }

  async read(): Promise<ConnectionStats> {
    let report: RTCStatsReport;
    try {
      report = await this.pc.getStats();
    } catch {
      return EMPTY_STATS;
    }

    const byId = new Map<string, AnyStat>();
    for (const stat of report.values()) byId.set((stat as AnyStat).id, stat as AnyStat);

    const pair = findSelectedPair(byId);
    if (!pair) return EMPTY_STATS;

    const local = lookup(byId, pair.localCandidateId);
    const remote = lookup(byId, pair.remoteCandidateId);

    const localType = typeof local?.candidateType === 'string' ? local.candidateType : null;
    const remoteType = typeof remote?.candidateType === 'string' ? remote.candidateType : null;

    const now = typeof pair.timestamp === 'number' ? pair.timestamp : performance.now();
    const bytesSent = numberOr(pair.bytesSent, 0);
    const bytesReceived = numberOr(pair.bytesReceived, 0);

    let outboundKbps: number | null = null;
    let inboundKbps: number | null = null;
    if (this.previous) {
      const elapsedSeconds = (now - this.previous.ts) / 1000;
      if (elapsedSeconds > 0.1) {
        outboundKbps = toKbps(bytesSent - this.previous.bytesSent, elapsedSeconds);
        inboundKbps = toKbps(bytesReceived - this.previous.bytesReceived, elapsedSeconds);
      }
    }
    this.previous = { ts: now, bytesSent, bytesReceived };

    const inboundVideo = findInboundVideo(byId);

    return {
      path: classifyPath(localType, remoteType),
      localCandidateType: localType,
      remoteCandidateType: remoteType,
      protocol: typeof local?.protocol === 'string' ? local.protocol : null,
      roundTripMs:
        typeof pair.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null,
      outboundKbps,
      inboundKbps,
      packetsLost: inboundVideo && typeof inboundVideo.packetsLost === 'number' ? inboundVideo.packetsLost : null,
      remoteVideoSize:
        inboundVideo && typeof inboundVideo.frameWidth === 'number' && typeof inboundVideo.frameHeight === 'number'
          ? { width: inboundVideo.frameWidth, height: inboundVideo.frameHeight }
          : null,
      availableOutgoingKbps:
        typeof pair.availableOutgoingBitrate === 'number'
          ? Math.round(pair.availableOutgoingBitrate / 1000)
          : null,
    };
  }
}

type AnyStat = RTCStats & Record<string, unknown>;

/** Stat cross-references are `unknown` on an index signature, so check first. */
function lookup(byId: Map<string, AnyStat>, id: unknown): AnyStat | undefined {
  return typeof id === 'string' ? byId.get(id) : undefined;
}

/**
 * Find the candidate pair actually carrying traffic.
 *
 * Preferred route is the transport's `selectedCandidatePairId` (accurate and
 * unambiguous). Firefox historically did not expose it, so fall back to the
 * nominated succeeded pair, then to any succeeded pair.
 */
function findSelectedPair(byId: Map<string, AnyStat>): AnyStat | null {
  for (const stat of byId.values()) {
    if (stat.type === 'transport' && typeof stat.selectedCandidatePairId === 'string') {
      const pair = byId.get(stat.selectedCandidatePairId);
      if (pair) return pair;
    }
  }

  let fallback: AnyStat | null = null;
  for (const stat of byId.values()) {
    if (stat.type !== 'candidate-pair' || stat.state !== 'succeeded') continue;
    if (stat.nominated === true) return stat;
    fallback ??= stat;
  }
  return fallback;
}

function findInboundVideo(byId: Map<string, AnyStat>): AnyStat | null {
  for (const stat of byId.values()) {
    if (stat.type === 'inbound-rtp' && stat.kind === 'video') return stat;
  }
  return null;
}

export function classifyPath(localType: string | null, remoteType: string | null): ConnectionPath {
  if (!localType || !remoteType) return 'unknown';
  if (localType === 'relay' || remoteType === 'relay') return 'relayed';
  if (localType === 'host' && remoteType === 'host') return 'direct';
  return 'nat-traversal';
}

export const PATH_LABEL: Record<ConnectionPath, string> = {
  unknown: 'Determining…',
  direct: 'P2P · direct (same network)',
  'nat-traversal': 'P2P · via STUN/NAT traversal',
  relayed: 'Relayed via TURN (not direct P2P)',
};

export const PATH_SHORT_LABEL: Record<ConnectionPath, string> = {
  unknown: '…',
  direct: 'P2P',
  'nat-traversal': 'P2P',
  relayed: 'TURN',
};

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toKbps(byteDelta: number, seconds: number): number | null {
  if (byteDelta < 0) return null; // counter reset, e.g. after an ICE restart
  return Math.round((byteDelta * 8) / seconds / 1000);
}
