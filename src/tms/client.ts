import type { NdrEvent, NdrPage, PincodeInfo, TmsShipment, WriteAction } from './types.js';
import { type Priority, RateLimiter } from './rateLimiter.js';

/** The TMS understood the request and said no (4xx). Retrying the same thing cannot help. */
export class TmsRejected extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** The TMS did not give a usable answer in time. A write may or may not have been applied. */
export class TmsUnavailable extends Error {}

interface RequestOptions {
  body?: unknown;
  idempotencyKey?: string;
  priority?: Priority;
}

export interface TmsClientOptions {
  baseUrl: string;
  apiKey: string;
  limiter?: RateLimiter;
  /** One HTTP attempt. */
  timeoutMs?: number;
  /** All attempts together, including waits. */
  deadlineMs?: number;
  /** Same for background reads. Must be longer than the 60 s rate window, or a page sweep never ends. */
  backgroundDeadlineMs?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class TmsClient {
  readonly limiter: RateLimiter;
  private readonly o: Required<Omit<TmsClientOptions, 'limiter'>>;

  constructor(options: TmsClientOptions) {
    this.limiter = options.limiter ?? new RateLimiter();
    this.o = { timeoutMs: 8000, deadlineMs: 55_000, backgroundDeadlineMs: 300_000, maxAttempts: 7, baseBackoffMs: 250, ...options };
  }

  /**
   * One logical request = up to `maxAttempts` HTTP attempts with exponential backoff and jitter.
   * Timeouts, dropped connections and 5xx are retried. Every attempt of a write carries the SAME
   * Idempotency-Key, so if the TMS applied it but the response was lost, the retry just replays
   * the first result instead of booking a second re-attempt.
   */
  private async request<T>(method: 'GET' | 'POST', path: string, opts: RequestOptions = {}): Promise<T> {
    const deadline = Date.now() + (opts.priority === 'background' ? this.o.backgroundDeadlineMs : this.o.deadlineMs);
    let lastError = 'no attempt made';

    for (let attempt = 1; attempt <= this.o.maxAttempts; attempt++) {
      try {
        await this.limiter.acquire(opts.priority ?? 'interactive', deadline);
      } catch (e) {
        throw new TmsUnavailable(`${lastError}; ${(e as Error).message}`);
      }

      try {
        const res = await fetch(this.o.baseUrl + path, {
          method,
          headers: {
            authorization: `Bearer ${this.o.apiKey}`,
            'content-type': 'application/json',
            ...(opts.idempotencyKey ? { 'idempotency-key': opts.idempotencyKey } : {}),
          },
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: AbortSignal.timeout(this.o.timeoutMs),
        });

        if (res.status === 429) {
          this.limiter.block((Number(res.headers.get('retry-after')) || 5) * 1000);
          lastError = '429 rate limited';
          attempt--; // waiting our turn is not a failure; the deadline still bounds it
          continue;
        }
        if (res.status >= 500) {
          lastError = `HTTP ${res.status}`;
        } else {
          const json = (await res.json()) as { error?: { code: string; message: string } };
          if (res.ok) return json as T;
          throw new TmsRejected(res.status, json.error?.code ?? 'UNKNOWN', json.error?.message ?? 'rejected');
        }
      } catch (e) {
        if (e instanceof TmsRejected) throw e;
        lastError = (e as Error).message; // timeout, reset connection, or a cut-off body
      }

      const backoff = this.o.baseBackoffMs * 2 ** (attempt - 1) * (0.5 + Math.random());
      if (attempt === this.o.maxAttempts || Date.now() + backoff > deadline) break;
      await sleep(backoff);
    }
    throw new TmsUnavailable(lastError);
  }

  listNdr(page: number, status?: 'open' | 'closed', priority: Priority = 'background'): Promise<NdrPage> {
    const q = new URLSearchParams({ page: String(page), per_page: '50', ...(status ? { status } : {}) });
    return this.request('GET', `/v1/ndr?${q}`, { priority });
  }

  async getNdr(awb: string): Promise<NdrEvent | null> {
    const page = await this.request<NdrPage>('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    return page.data[0] ?? null;
  }

  getShipment(awb: string): Promise<TmsShipment> {
    return this.request('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
  }

  getPincode(pincode: string): Promise<PincodeInfo> {
    return this.request('GET', `/v1/pincodes/${encodeURIComponent(pincode)}`);
  }

  /** The key is a required argument on purpose: a write without one can double-book a courier. */
  write(awb: string, action: WriteAction, body: unknown, idempotencyKey: string): Promise<TmsShipment> {
    return this.request('POST', `/v1/shipments/${encodeURIComponent(awb)}/${action}`, { body, idempotencyKey });
  }

  createSandboxNdr(body: { reason_code: string; language?: string; customer_name: string }, key: string): Promise<NdrEvent> {
    return this.request('POST', '/v1/sandbox/ndr', { body, idempotencyKey: key });
  }

  registerWebhook(url: string): Promise<unknown> {
    return this.request('POST', '/v1/webhooks', { body: { url }, priority: 'background', idempotencyKey: `webhook-${url.length}-${url.slice(-12)}` });
  }
}
