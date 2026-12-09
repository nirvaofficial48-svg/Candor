import { describe, expect, it } from 'vitest';
import {
  RateLimiter,
  TtlCache,
  connectorEnabled,
  fetchJson,
  type Clock,
  type Connector,
  type FetchLike,
} from '../src/connectors/base.js';

/** Virtual clock: sleep advances time instantly, so tests are deterministic and fast. */
function fakeClock(start = 0): Clock & { t: number; sleeps: number[] } {
  const c = {
    t: start,
    sleeps: [] as number[],
    now: () => c.t,
    sleep: (ms: number) => {
      c.sleeps.push(ms);
      c.t += ms;
      return Promise.resolve();
    },
  };
  return c;
}

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function scripted(...replies: (Response | Error)[]): FetchLike & { calls: string[] } {
  const calls: string[] = [];
  const f = (url: string) => {
    calls.push(url);
    const next = replies.shift();
    if (next === undefined) throw new Error('no more scripted replies');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return Object.assign(f, { calls });
}

describe('RateLimiter', () => {
  it('rate limiter never exceeds perSecond under burst', async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(3, clock);
    const times: number[] = [];
    await Promise.all(Array.from({ length: 10 }, () => limiter.acquire().then(() => times.push(clock.now()))));
    expect(times).toHaveLength(10);
    for (const t of times) expect(times.filter((u) => u > t - 1000 && u <= t).length).toBeLessThanOrEqual(3);
    expect(Math.max(...times)).toBeGreaterThanOrEqual(3000); // 10 calls at 3/s need at least 3 full windows
  });

  it('rejects a non-positive rate', () => {
    expect(() => new RateLimiter(0, fakeClock())).toThrow();
  });
});

describe('TtlCache', () => {
  it('cache serves within ttl and refetches after', () => {
    const clock = fakeClock(1_000);
    const cache = new TtlCache<string>(clock);
    cache.set('gdp', 'v1', 500);
    clock.t = 1_499;
    expect(cache.get('gdp')).toBe('v1');
    clock.t = 1_500;
    expect(cache.get('gdp')).toBeUndefined();
  });
});

describe('fetchJson', () => {
  const base = { url: 'https://api.example.org/series?id=X' };

  it('retry with backoff on 429/5xx, no retry on 4xx', async () => {
    const clock = fakeClock();
    const f = scripted(response(429, {}), response(503, {}), response(200, { ok: 1 }));
    const r = await fetchJson({ ...base, fetch: f, clock });
    expect(r).toEqual({ ok: true, data: { ok: 1 } });
    expect(f.calls).toHaveLength(3);
    expect(clock.sleeps[1] ?? 0).toBeGreaterThan(clock.sleeps[0] ?? 0); // exponential backoff

    const f404 = scripted(response(404, { error: 'no such series' }));
    const r404 = await fetchJson({ ...base, fetch: f404, clock: fakeClock() });
    expect(f404.calls).toHaveLength(1);
    expect(r404.ok).toBe(false);
    if (!r404.ok) expect(r404.error).toMatchObject({ code: 'NOT_FOUND', retryable: false });

    const f400 = scripted(response(400, {}));
    const r400 = await fetchJson({ ...base, fetch: f400, clock: fakeClock() });
    expect(f400.calls).toHaveLength(1);
    if (!r400.ok) expect(r400.error.code).toBe('UPSTREAM_ERROR');
  });

  it('gives up after the last attempt with a retryable failure, honouring Retry-After', async () => {
    const clock = fakeClock();
    const f = scripted(response(429, {}, { 'retry-after': '7' }), response(429, {}), response(429, {}));
    const r = await fetchJson({ ...base, fetch: f, clock, attempts: 3 });
    expect(clock.sleeps[0]).toBe(7_000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
  });

  it('200 with error body is mapped to ok:false', async () => {
    const worldBankStyleError = [{ message: [{ id: '120', key: 'Invalid value', value: 'The provided parameter value is not valid' }] }];
    const f = scripted(response(200, worldBankStyleError));
    const r = await fetchJson({
      ...base,
      fetch: f,
      clock: fakeClock(),
      errorInBody: (b) => (Array.isArray(b) && typeof b[0] === 'object' && b[0] !== null && 'message' in b[0] ? 'source reported an error' : null),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UPSTREAM_ERROR');
  });

  it('a body that is not JSON is a failure, never a guess', async () => {
    const f = scripted(new Response('<html>maintenance</html>', { status: 200 }));
    const r = await fetchJson({ ...base, fetch: f, clock: fakeClock() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UPSTREAM_ERROR');
  });

  it('network errors are retried, then reported; timeouts are reported as TIMEOUT', async () => {
    const f = scripted(new TypeError('fetch failed'), response(200, [1]));
    expect(await fetchJson({ ...base, fetch: f, clock: fakeClock() })).toEqual({ ok: true, data: [1] });

    const abort = new DOMException('The operation timed out', 'TimeoutError');
    const t = scripted(abort, abort, abort);
    const r = await fetchJson({ ...base, fetch: t, clock: fakeClock() });
    if (!r.ok) expect(r.error).toMatchObject({ code: 'TIMEOUT', retryable: true });
    expect(r.ok).toBe(false);
  });

  it('only https URLs are fetched', async () => {
    const f = scripted(response(200, {}));
    const r = await fetchJson({ url: 'http://api.example.org/x', fetch: f, clock: fakeClock() });
    expect(f.calls).toHaveLength(0);
    if (!r.ok) expect(r.error.code).toBe('INVALID_INPUT');
  });
});

describe('connectorEnabled', () => {
  const make = (termsAudited: boolean, commercialUseAllowed: boolean | 'unknown'): Connector<string, number> => ({
    id: 'x',
    termsAudited,
    commercialUseAllowed,
    fetch: () => Promise.resolve({ ok: false, error: { code: 'INTERNAL', message: 'unused', retryable: false } }),
  });

  it('paid tier refuses connector with unknown commercial-use status', () => {
    expect(connectorEnabled(make(true, 'unknown'), 'paid')).toBe(false);
    expect(connectorEnabled(make(false, true), 'paid')).toBe(false);
    expect(connectorEnabled(make(true, false), 'paid')).toBe(false);
    expect(connectorEnabled(make(true, true), 'paid')).toBe(true);
  });

  it('local tier allows any connector (the user runs it for themselves)', () => {
    expect(connectorEnabled(make(false, 'unknown'), 'local')).toBe(true);
  });
});
