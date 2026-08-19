/**
 * Per-connection token bucket.
 *
 * ICE candidate exchange arrives in bursts — a peer can emit dozens of
 * candidates in a few hundred milliseconds — so the bucket is deliberately
 * generous. Its job is to stop one socket from pinning the event loop, not to
 * police ordinary use.
 */

export class TokenBucket {
  private tokens: number;
  private lastRefill: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    now: number = Date.now(),
  ) {
    this.tokens = capacity;
    this.lastRefill = now;
  }

  /** Consume one token. Returns false when the caller should be throttled. */
  tryConsume(now: number = Date.now()): boolean {
    this.refill(now);
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  private refill(now: number): void {
    const elapsedSeconds = (now - this.lastRefill) / 1000;
    if (elapsedSeconds <= 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSeconds * this.refillPerSecond);
    this.lastRefill = now;
  }
}
