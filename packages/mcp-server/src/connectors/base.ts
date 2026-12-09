import { fail, ok, type ToolResult } from '../core/errors.js';
import type { Sourced } from '../core/provenance.js';

/**
 * Connector framework (plan 03 Task 2): every external data source goes through here.
 * - rate limits are enforced per source;
 * - responses are cached;
 * - 429 and 5xx are retried with backoff, other 4xx are not;
 * - a 200 whose body is an error, or a body that is not JSON, is a failure, never a value;
 * - a source is used in the paid tier only once its commercial-use terms are audited and allowed.
 * Clock and fetch are injected so tests are deterministic.
 */

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ConnectorContext {
  fetch: FetchLike;
  clock: Clock;
}

export interface Connector<Q, R> {
  id: string;
  termsAudited: boolean;
  commercialUseAllowed: boolean | 'unknown';
  fetch(q: Q, ctx: ConnectorContext): Promise<ToolResult<Sourced<R>>>;
}

export type Tier = 'local' | 'paid';

/** Paid tier needs audited terms that allow commercial use; local (the user's own machine) allows any source. */
export function connectorEnabled(c: Pick<Connector<never, unknown>, 'termsAudited' | 'commercialUseAllowed'>, tier: Tier): boolean {
  return tier === 'local' || (c.termsAudited && c.commercialUseAllowed === true);
}

/** Sliding one-second window: at most `perSecond` grants in any 1000 ms. Concurrent callers queue in order. */
export class RateLimiter {
  private readonly granted: number[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly perSecond: number,
    private readonly clock: Clock = systemClock,
  ) {
    if (!(perSecond > 0) || !Number.isFinite(perSecond)) throw new Error('perSecond must be a positive number');
  }

  acquire(): Promise<void> {
    const turn = this.queue.then(() => this.take());
    this.queue = turn;
    return turn;
  }

  private async take(): Promise<void> {
    for (;;) {
      const now = this.clock.now();
      while (this.granted.length > 0 && (this.granted[0] ?? 0) <= now - 1000) this.granted.shift();
      if (this.granted.length < this.perSecond) {
        this.granted.push(now);
        return;
      }
      await this.clock.sleep((this.granted[0] ?? now) + 1000 - now);
    }
  }
}

export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; expires: number }>();

  constructor(private readonly clock: Clock = systemClock) {}

  get(key: string): V | undefined {
    const e = this.entries.get(key);
    if (e === undefined) return undefined;
    if (this.clock.now() >= e.expires) {
      this.entries.delete(key);
      return undefined;
    }
    return e.value;
  }

  set(key: string, value: V, ttlMs: number): void {
    this.entries.set(key, { value, expires: this.clock.now() + ttlMs });
  }
}

export interface FetchJsonOptions {
  url: string;
  fetch: FetchLike;
  clock: Clock;
  headers?: Record<string, string>;
  attempts?: number;
  timeoutMs?: number;
  baseDelayMs?: number;
  /** Detects sources that answer HTTP 200 with an error payload. Returns a message, or null if the body is data. */
  errorInBody?: (body: unknown) => string | null;
}

const MAX_RETRY_AFTER_MS = 60_000;

function retryAfterMs(res: Response): number | null {
  const v = res.headers.get('retry-after');
  if (v === null) return null;
  const secs = Number(v);
  return Number.isFinite(secs) && secs >= 0 ? Math.min(secs * 1000, MAX_RETRY_AFTER_MS) : null;
}

function isTimeout(e: unknown): boolean {
  return e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
}

/** GET a JSON document over https with retries. Never returns guessed data: every failure is a ToolResult. */
export async function fetchJson(o: FetchJsonOptions): Promise<ToolResult<unknown>> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(o.url);
  } catch {
    return fail('INVALID_INPUT', `not a valid URL: ${o.url}`, false);
  }
  if (parsedUrl.protocol !== 'https:') return fail('INVALID_INPUT', 'connectors only fetch https URLs', false);

  const attempts = Math.max(1, o.attempts ?? 3);
  const baseDelay = o.baseDelayMs ?? 1_000;
  let last = fail('UPSTREAM_ERROR', 'no attempt made', true);
  for (let attempt = 0; attempt < attempts; attempt++) {
    let res: Response;
    try {
      res = await o.fetch(o.url, {
        headers: { accept: 'application/json', ...o.headers },
        signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
      });
    } catch (e: unknown) {
      last = isTimeout(e)
        ? fail('TIMEOUT', `request to ${parsedUrl.host} timed out`, true)
        : fail('UPSTREAM_ERROR', `network error contacting ${parsedUrl.host}: ${e instanceof Error ? e.message : String(e)}`, true);
      if (attempt < attempts - 1) await o.clock.sleep(baseDelay * 2 ** attempt);
      continue;
    }

    if (res.status === 429 || res.status >= 500) {
      last =
        res.status === 429
          ? fail('RATE_LIMITED', `${parsedUrl.host} is rate limiting requests (HTTP 429)`, true)
          : fail('UPSTREAM_ERROR', `${parsedUrl.host} returned HTTP ${res.status}`, true);
      if (attempt < attempts - 1) await o.clock.sleep(retryAfterMs(res) ?? baseDelay * 2 ** attempt);
      continue;
    }
    if (res.status === 404) return fail('NOT_FOUND', `${parsedUrl.host} has no such resource (HTTP 404)`, false);
    if (!res.ok) return fail('UPSTREAM_ERROR', `${parsedUrl.host} rejected the request (HTTP ${res.status})`, false);

    let body: unknown;
    try {
      body = JSON.parse(await res.text());
    } catch {
      return fail('UPSTREAM_ERROR', `${parsedUrl.host} returned a body that is not JSON`, false);
    }
    const problem = o.errorInBody?.(body) ?? null;
    if (problem !== null) return fail('UPSTREAM_ERROR', `${parsedUrl.host}: ${problem}`, false);
    return ok(body);
  }
  return last;
}
