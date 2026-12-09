import { fail, ok, type ToolResult } from '../core/errors.js';
import { sourced, type Sourced } from '../core/provenance.js';
import { wrapUntrusted, type Untrusted } from '../core/untrusted.js';
import { RateLimiter, TtlCache, fetchJson, systemClock, type Clock, type ConnectorContext } from './base.js';

export interface SeriesPoint {
  date: string;
  value: number;
  /** Set when the source's value is a forecast rather than an observation. */
  projection?: true;
}

export interface Series {
  id: string;
  /** The source's own name for the series: external text, untrusted. */
  title?: Untrusted;
  /** The source's own unit label: external text, untrusted. */
  unit?: Untrusted;
  /** A annual, Q quarterly, M monthly, W weekly, D daily, or '' when unknown. */
  frequency: string;
  points: SeriesPoint[];
  /** Latest observed (non-projection) period. Freshness is judged on this. */
  latestDate: string;
  /** True when latestDate is older than the source's expected cadence allows. */
  stale: boolean;
  /** Plain-language caveats the assistant must pass on. Tool-generated only. */
  notes: string[];
  /** Messages the source attached to the data: external text, untrusted. */
  sourceNotes?: Untrusted[];
}

/** Days after the end of the latest period before a series counts as stale (design decision, 2026-12-10). */
export const MAX_AGE_DAYS: Readonly<Record<string, number>> = { A: 730, Q: 270, M: 120, W: 30, D: 21 };

const DAY = 86_400_000;

/** End of the period a date label refers to (UTC ms), or null if the label is not understood. */
export function periodEnd(date: string, frequency: string): number | null {
  let m = /^(\d{4})$/.exec(date);
  if (m) return Date.UTC(Number(m[1]) + 1, 0, 1) - 1;
  m = /^(\d{4})-Q([1-4])$/.exec(date);
  if (m) return Date.UTC(Number(m[1]), Number(m[2]) * 3, 1) - 1;
  m = /^(\d{4})-(\d{2})$/.exec(date);
  if (m) return Date.UTC(Number(m[1]), Number(m[2]), 1) - 1;
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const d = Number(m[3]);
    if (frequency === 'A') return Date.UTC(y + 1, 0, 1) - 1;
    if (frequency === 'Q') return Date.UTC(y, Math.floor(mo / 3) * 3 + 3, 1) - 1;
    if (frequency === 'M') return Date.UTC(y, mo + 1, 1) - 1;
    return Date.UTC(y, mo, d + 1) - 1;
  }
  return null;
}

/** Guess the frequency from the median gap between dated points (FRED observations do not state it). */
export function inferFrequency(dates: string[]): string {
  const ts = dates.map((d) => Date.parse(d)).filter(Number.isFinite).sort((a, b) => a - b);
  if (ts.length < 2) return '';
  const gaps = ts.slice(1).map((t, i) => (t - (ts[i] ?? t)) / DAY).sort((a, b) => a - b);
  const g = gaps[Math.floor(gaps.length / 2)] ?? 0;
  if (g >= 300) return 'A';
  if (g >= 80) return 'Q';
  if (g >= 25) return 'M';
  if (g >= 6) return 'W';
  return 'D';
}

/** Sort, find the latest observed point, and set the stale flag. */
export function finishSeries(
  base: Omit<Series, 'latestDate' | 'stale' | 'points' | 'notes'> & { points: SeriesPoint[]; notes?: string[] },
  now: number,
): Series {
  const points = [...base.points].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const observed = points.filter((p) => p.projection !== true);
  const latestDate = observed.at(-1)?.date ?? '';
  const end = latestDate ? periodEnd(latestDate, base.frequency) : null;
  const maxAge = MAX_AGE_DAYS[base.frequency];
  const notes = [...(base.notes ?? [])];
  let stale = false;
  if (end === null || maxAge === undefined) {
    notes.push('freshness could not be checked (unknown period format or frequency)');
  } else {
    stale = now - end > maxAge * DAY;
    if (stale) notes.push(`latest observation ${latestDate} is older than expected for this source's cadence`);
  }
  return { ...base, points, latestDate, stale, notes };
}

export interface ClientOptions {
  clock?: Clock;
  perSecond: number;
  cacheTtlMs?: number;
}

export interface GetOptions {
  /** URL actually requested (may contain a key). */
  url: string;
  /** Strings that must never appear in results (API keys). */
  secrets?: string[];
  headers?: Record<string, string>;
  errorInBody?: (body: unknown) => string | null;
}

const DEFAULT_TTL_MS = 6 * 3_600_000;

/** Honest client identity sent to every source. A source's own rule (e.g. EDGAR's contact User-Agent) overrides it. */
export const CLIENT_USER_AGENT = 'candor-mcp/0.0.0 (open-source honesty tools)';

/** Rate-limited, cached JSON GET for one source. Failure messages are scrubbed of secrets. */
export class SourceClient {
  readonly clock: Clock;
  private readonly limiter: RateLimiter;
  private readonly cache: TtlCache<unknown>;
  private readonly ttl: number;

  constructor(o: ClientOptions) {
    this.clock = o.clock ?? systemClock;
    this.limiter = new RateLimiter(o.perSecond, this.clock);
    this.cache = new TtlCache<unknown>(this.clock);
    this.ttl = o.cacheTtlMs ?? DEFAULT_TTL_MS;
  }

  async get(g: GetOptions, ctx: ConnectorContext): Promise<ToolResult<unknown>> {
    const hit = this.ttl > 0 ? this.cache.get(g.url) : undefined;
    if (hit !== undefined) return ok(hit);
    await this.limiter.acquire();
    const opts = {
      url: g.url,
      fetch: ctx.fetch,
      clock: ctx.clock,
      headers: { 'user-agent': CLIENT_USER_AGENT, ...g.headers },
      ...(g.errorInBody ? { errorInBody: g.errorInBody } : {}),
    };
    const r = await fetchJson(opts);
    if (!r.ok) {
      let message = r.error.message;
      for (const s of g.secrets ?? []) if (s) message = message.split(s).join('[redacted]');
      return { ok: false, error: { ...r.error, message } };
    }
    if (this.ttl > 0) this.cache.set(g.url, r.data, this.ttl);
    return r;
  }
}

export function provenanceFor<T>(value: T, source: string, publicUrl: string, now: number, asOf?: string): Sourced<T> {
  return sourced(value, {
    kind: 'sourced',
    source,
    url: publicUrl,
    retrievedAt: new Date(now).toISOString(),
    ...(asOf ? { asOf } : {}),
  });
}

/** Query values go into URL paths: allow only conservative identifier characters. */
export function safeId(v: string, pattern = /^[A-Za-z0-9._@,+-]{1,120}$/): boolean {
  return pattern.test(v) && !v.includes('..');
}

export const invalid = (what: string) => fail('INVALID_INPUT', `${what} contains characters that are not allowed`, false);

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Wrap a source-provided label as untrusted, or undefined when empty. */
export function label(text: unknown, source: string): Untrusted | undefined {
  return typeof text === 'string' && text.trim() ? wrapUntrusted(text, source) : undefined;
}

/** Period labels the connectors accept: YYYY, YYYY-Qn, YYYY-MM, YYYY-MM-DD. Anything else is not a date. */
export const PERIOD = /^\d{4}(-(Q[1-4]|\d{2}(-\d{2})?))?$/;
