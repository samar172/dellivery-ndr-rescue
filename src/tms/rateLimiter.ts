export type Priority = 'interactive' | 'background';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Sliding-window limiter for one TMS key (the TMS allows 30 requests a minute).
 * We stay a little under the limit, and background work (polling) may only use part of the
 * window, so a customer waiting for a reply never queues behind a page sweep.
 */
export class RateLimiter {
  private sent: number[] = [];
  private blockedUntil = 0;

  constructor(
    private readonly limit = 28,
    private readonly backgroundLimit = 14,
    private readonly windowMs = 60_000,
  ) {}

  /** Called on a 429: nobody sends until the TMS says so. */
  block(ms: number): void {
    this.blockedUntil = Math.max(this.blockedUntil, Date.now() + ms);
  }

  /** Resolves when a request may be sent. Rejects if that would be after `deadline`. */
  async acquire(priority: Priority, deadline = Infinity): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.sent = this.sent.filter((t) => t > now - this.windowMs);
      const max = priority === 'background' ? this.backgroundLimit : this.limit;
      let wait = Math.max(0, this.blockedUntil - now);
      if (wait === 0 && this.sent.length < max) {
        this.sent.push(now);
        return;
      }
      // The slot opens when enough old requests leave the window.
      const blocker = this.sent[this.sent.length - max];
      if (blocker !== undefined) wait = Math.max(wait, blocker + this.windowMs - now);
      wait = Math.max(wait, 25);
      if (now + wait > deadline) throw new Error('rate limit: deadline exceeded');
      await sleep(wait);
    }
  }
}
