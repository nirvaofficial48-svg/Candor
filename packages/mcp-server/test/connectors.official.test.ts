import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { connectorEnabled, type Clock, type ConnectorContext } from '../src/connectors/base.js';
import { bls } from '../src/connectors/bls.js';
import { edgar } from '../src/connectors/edgar.js';
import { fred } from '../src/connectors/fred.js';
import { imf } from '../src/connectors/imf.js';
import { oecd } from '../src/connectors/oecd.js';
import { worldBank } from '../src/connectors/worldBank.js';
import { SourcedSchema } from '../src/core/provenance.js';
import { z } from 'zod';
import { routed } from './helpers.js';

const RECORDED = Date.parse('2026-12-10T02:30:00Z');
const FAR_FUTURE = Date.parse('2031-06-01T00:00:00Z');

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

function clockAt(t: number): Clock & { t: number } {
  const c = { t, now: () => c.t, sleep: (ms: number) => ((c.t += ms), Promise.resolve()) };
  return c;
}

interface Stub extends ConnectorContext {
  calls: { url: string; headers: Record<string, string> }[];
}

function stub(body: unknown, at = RECORDED, status = 200): Stub {
  const clock = clockAt(at);
  const calls: Stub['calls'] = [];
  return {
    clock,
    calls,
    fetch: (url, init) => {
      calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
    },
  };
}

const ProvenancedSeries = SourcedSchema(z.object({ points: z.array(z.object({ date: z.string(), value: z.number() })) }));

describe('World Bank', () => {
  it('maps source payload to Series, oldest first, with sourced provenance', async () => {
    const ctx = stub(fixture('worldbank-gdp-us.json'));
    const r = await worldBank({ clock: ctx.clock }).fetch({ country: 'US', indicator: 'NY.GDP.MKTP.CD' }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = r.data.value;
    expect(s).toMatchObject({ id: 'NY.GDP.MKTP.CD', frequency: 'A', stale: false });
    expect(s.title).toEqual({ untrusted: true, source: 'World Bank indicator name', text: 'GDP (current US$)' });
    expect(s.points.at(-1)).toEqual({ date: '2025', value: 30769700000000 });
    expect(s.points.map((p) => p.date)).toEqual([...s.points.map((p) => p.date)].sort());
    expect(r.data.provenance[0]).toMatchObject({ kind: 'sourced', asOf: '2026-11-11', retrievedAt: '2026-12-10T02:30:00.000Z' });
    expect(r.data.provenance[0]?.url).toContain('api.worldbank.org');
    expect(ProvenancedSeries.safeParse(r.data).success).toBe(true);
  });

  it('200 with an error body is a failure', async () => {
    const ctx = stub(fixture('worldbank-error.json'));
    const r = await worldBank({ clock: ctx.clock }).fetch({ country: 'US', indicator: 'NOT.A.CODE' }, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/not valid/);
  });

  it('empty series → ok:false EMPTY_SERIES', async () => {
    const ctx = stub([{ page: 0, pages: 0, per_page: 50, total: 0, sourceid: null, lastupdated: '2026-11-11' }, null]);
    const r = await worldBank({ clock: ctx.clock }).fetch({ country: 'US', indicator: 'SP.POP.TOTL' }, ctx);
    expect(r.ok ? 'OK' : r.error.code).toBe('EMPTY_SERIES');
  });

  it('stale (latest point older than the expected cadence) → stale flag', async () => {
    const ctx = stub(fixture('worldbank-gdp-us.json'), FAR_FUTURE);
    const r = await worldBank({ clock: ctx.clock }).fetch({ country: 'US', indicator: 'NY.GDP.MKTP.CD' }, ctx);
    expect(r.ok && r.data.value.stale).toBe(true);
  });

  it('rejects unsafe query values without fetching', async () => {
    const ctx = stub({});
    const r = await worldBank({ clock: ctx.clock }).fetch({ country: 'US/../x', indicator: 'NY.GDP' }, ctx);
    expect(r.ok ? 'OK' : r.error.code).toBe('INVALID_INPUT');
    expect(ctx.calls).toHaveLength(0);
  });
});

describe('World Bank other sources (Global Economic Prospects)', () => {
  it('requests the source and flags rows the source marks as forecasts (obs_status F)', async () => {
    const ctx = stub(fixture('worldbank-gep-usa.json'));
    const r = await worldBank({ clock: ctx.clock }).fetch({ country: 'USA', indicator: 'NYGDPMKTPKDZ', source: '27' }, ctx);
    if (!r.ok) throw new Error(r.error.message);
    expect(ctx.calls[0]?.url).toContain('source=27');
    expect(r.data.value.points.find((p) => p.date === '2027')).toEqual({ date: '2027', value: 2.1, projection: true });
    expect(r.data.provenance[0]?.asOf).toBe('2026-06-11');
    expect(r.data.provenance[0]?.url).toContain('source=27');
  });

  it('rejects a non-numeric source id', async () => {
    const ctx = stub({});
    const r = await worldBank({ clock: ctx.clock }).fetch({ country: 'USA', indicator: 'X', source: '27&x=1' }, ctx);
    expect(r.ok ? 'OK' : r.error.code).toBe('INVALID_INPUT');
  });
});

describe('IMF DataMapper metadata', () => {
  it('takes title, unit, edition and last-modified date from the indicators endpoint', async () => {
    const ctx = routed([['api/v1/indicators', fixture('imf-indicators.json')], ['api/v1/NGDP_RPCH', fixture('imf-ngdp-rpch.json')]], RECORDED);
    const r = await imf({ clock: ctx.clock }).fetch({ indicator: 'NGDP_RPCH', country: 'USA' }, ctx);
    if (!r.ok) throw new Error(r.error.message);
    expect([r.data.value.title?.text, r.data.value.unit?.text]).toEqual(['Real GDP growth', 'Annual percent change']);
    expect(r.data.value.title?.untrusted).toBe(true);
    expect(r.data.provenance[0]).toMatchObject({ source: 'IMF World Economic Outlook (October 2026)', asOf: '2026-10-08' });
  });

  it('metadata unavailable → data still returned, with a note saying the edition is unknown', async () => {
    const ctx = routed([['api/v1/NGDP_RPCH', fixture('imf-ngdp-rpch.json')]], RECORDED);
    const r = await imf({ clock: ctx.clock }).fetch({ indicator: 'NGDP_RPCH', country: 'USA' }, ctx);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.value.notes.join(' ')).toMatch(/edition.*unknown/);
    expect(r.data.provenance[0]?.asOf).toBeUndefined();
  });
});

describe('IMF DataMapper', () => {
  it('picks the requested country even though the API returns every country', async () => {
    const ctx = stub(fixture('imf-ngdp-rpch.json'));
    const r = await imf({ clock: ctx.clock }).fetch({ indicator: 'NGDP_RPCH', country: 'USA' }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.value.points.find((p) => p.date === '2024')?.value).toBe(3);
  });

  it('flags years from the retrieval year onward as projections and says so', async () => {
    const ctx = stub(fixture('imf-ngdp-rpch.json'));
    const r = await imf({ clock: ctx.clock }).fetch({ indicator: 'NGDP_RPCH', country: 'USA' }, ctx);
    if (!r.ok) throw new Error(r.error.message);
    const s = r.data.value;
    expect(s.points.find((p) => p.date === '2025')?.projection).toBeUndefined();
    expect(s.points.find((p) => p.date === '2026')?.projection).toBe(true);
    expect(s.points.find((p) => p.date === '2031')?.projection).toBe(true);
    expect(s.notes.join(' ')).toMatch(/projection/i);
    expect(s.latestDate).toBe('2025'); // freshness is judged on actuals, not projections
  });

  it('a country the source does not have → EMPTY_SERIES', async () => {
    const ctx = stub(fixture('imf-ngdp-rpch.json'));
    const r = await imf({ clock: ctx.clock }).fetch({ indicator: 'NGDP_RPCH', country: 'FRA' }, ctx);
    expect(r.ok ? 'OK' : r.error.code).toBe('EMPTY_SERIES');
  });
});

describe('OECD SDMX', () => {
  const dataflow = 'OECD.SDD.STES,DSD_STES@DF_CLI';

  it('refuses to blend several series and lists what differs', async () => {
    const ctx = stub(fixture('oecd-cli-usa-mixed.json'));
    const r = await oecd({ clock: ctx.clock }).fetch({ dataflow, key: 'USA.M.LI.......' }, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('INVALID_INPUT');
      expect(r.error.message).toMatch(/4 series/);
      expect(r.error.message).toMatch(/ADJUSTMENT/);
    }
  });

  it('maps a single series, sorted by period, with names from the structure', async () => {
    const mixed = fixture('oecd-cli-usa-mixed.json') as { data: { dataSets: { observations: Record<string, unknown> }[] } };
    const ds = mixed.data.dataSets[0];
    if (ds === undefined) throw new Error('fixture has no dataset');
    ds.observations = Object.fromEntries(Object.entries(ds.observations).filter(([k]) => k.startsWith('0:0:0:0:0:0:0:0:0:')));
    const ctx = stub(mixed);
    const r = await oecd({ clock: ctx.clock }).fetch({ dataflow, key: 'USA.M.LI.IX._Z.AA.IX._Z.H' }, ctx);
    if (!r.ok) throw new Error(r.error.message);
    const s = r.data.value;
    expect(s.points).toHaveLength(18);
    expect(s.points.map((p) => p.date)).toEqual([...s.points.map((p) => p.date)].sort());
    expect(s.frequency).toBe('M');
    expect(s.unit?.text).toBe('Index');
    expect(s.title?.text).toMatch(/Composite leading indicator/);
  });

  it('no observations → EMPTY_SERIES', async () => {
    const mixed = fixture('oecd-cli-usa-mixed.json') as { data: { dataSets: { observations: Record<string, unknown> }[] } };
    const ds = mixed.data.dataSets[0];
    if (ds) ds.observations = {};
    const ctx = stub(mixed);
    const r = await oecd({ clock: ctx.clock }).fetch({ dataflow, key: 'USA.M.LI.IX._Z.AA.IX._Z.H' }, ctx);
    expect(r.ok ? 'OK' : r.error.code).toBe('EMPTY_SERIES');
  });
});

describe('BLS', () => {
  it('maps monthly periods to YYYY-MM, oldest first', async () => {
    const ctx = stub(fixture('bls-cpi.json'));
    const r = await bls({ clock: ctx.clock }).fetch({ seriesId: 'CUUR0000SA0' }, ctx);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.value.points.at(-1)).toEqual({ date: '2026-10', value: 337.511 });
    expect(r.data.value.frequency).toBe('M');
    expect(r.data.value.stale).toBe(false);
  });

  it('"REQUEST_SUCCEEDED" with no data and an error message is a failure, not an empty success', async () => {
    const ctx = stub(fixture('bls-invalid-series.json'));
    const r = await bls({ clock: ctx.clock }).fetch({ seriesId: 'NOTASERIES' }, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('uses v2 with the key when configured, and the key never appears in provenance', async () => {
    const ctx = stub(fixture('bls-cpi.json'));
    const r = await bls({ clock: ctx.clock, apiKey: 'SECRETKEY123' }).fetch({ seriesId: 'CUUR0000SA0' }, ctx);
    expect(ctx.calls[0]?.url).toContain('/v2/');
    expect(ctx.calls[0]?.url).toContain('SECRETKEY123');
    expect(JSON.stringify(r)).not.toContain('SECRETKEY123');
  });

  it('stale monthly series → stale flag', async () => {
    const ctx = stub(fixture('bls-cpi.json'), FAR_FUTURE);
    const r = await bls({ clock: ctx.clock }).fetch({ seriesId: 'CUUR0000SA0' }, ctx);
    expect(r.ok && r.data.value.stale).toBe(true);
  });
});

describe('FRED', () => {
  it('needs an API key and says so', async () => {
    const ctx = stub(fixture('fred-observations.json'));
    const r = await fred({ clock: ctx.clock }).fetch({ seriesId: 'UNRATE' }, ctx);
    expect(r.ok ? 'OK' : r.error.code).toBe('NOT_CONFIGURED');
    expect(ctx.calls).toHaveLength(0);
  });

  it('skips "." (missing) values and never leaks the key', async () => {
    const ctx = stub(fixture('fred-observations.json'));
    const r = await fred({ clock: ctx.clock, apiKey: 'FREDKEY999' }).fetch({ seriesId: 'UNRATE' }, ctx);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.value.points).toEqual([
      { date: '2026-07-01', value: 4.3 },
      { date: '2026-09-01', value: 4.4 },
      { date: '2026-10-01', value: 4.5 },
    ]);
    expect(r.data.value.notes.join(' ')).toMatch(/1 missing/);
    expect(JSON.stringify(r)).not.toContain('FREDKEY999');
  });

  it('a FRED error (HTTP 400 with the key in the request) never echoes the key', async () => {
    const ctx = stub({ error_code: 400, error_message: 'Bad Request. The series does not exist.' }, RECORDED, 400);
    const r = await fred({ clock: ctx.clock, apiKey: 'FREDKEY999' }).fetch({ seriesId: 'NOPE' }, ctx);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('FREDKEY999');
  });
});

describe('SEC EDGAR', () => {
  it('needs a contact User-Agent (fair-access rules) and says so', async () => {
    const ctx = stub(fixture('edgar-submissions.json'));
    const r = await edgar({ clock: ctx.clock }).fetch({ cik: '320193' }, ctx);
    expect(r.ok ? 'OK' : r.error.code).toBe('NOT_CONFIGURED');
    expect(ctx.calls).toHaveLength(0);
  });

  it('maps recent filings, pads the CIK and identifies the client', async () => {
    const ctx = stub(fixture('edgar-submissions.json'));
    const r = await edgar({ clock: ctx.clock, userAgent: 'Example Org admin@example.org' }).fetch({ cik: '320193' }, ctx);
    if (!r.ok) throw new Error(r.error.message);
    expect(ctx.calls[0]?.url).toBe('https://data.sec.gov/submissions/CIK0000320193.json');
    expect(ctx.calls[0]?.headers['user-agent']).toBe('Example Org admin@example.org');
    expect(r.data.value.filings[0]).toMatchObject({ form: '10-K', filingDate: '2026-11-01', accessionNumber: '0000320193-26-000101' });
    expect(r.data.value.filings[0]?.url).toBe('https://www.sec.gov/Archives/edgar/data/320193/000032019326000101/exmp-20260927.htm');
    expect(r.data.value.filings[2]?.reportDate).toBeUndefined();
  });

  it('source-specific rate limit honored: never more than 10 requests per second', async () => {
    const ctx = stub(fixture('edgar-submissions.json'));
    const times: number[] = [];
    const inner = ctx.fetch;
    ctx.fetch = (url, init) => {
      times.push(ctx.clock.now());
      return inner(url, init);
    };
    const c = edgar({ clock: ctx.clock, userAgent: 'Example Org admin@example.org', cacheTtlMs: 0 });
    await Promise.all(Array.from({ length: 25 }, () => c.fetch({ cik: '320193' }, ctx)));
    expect(times).toHaveLength(25);
    for (const t of times) expect(times.filter((u) => u > t - 1000 && u <= t).length).toBeLessThanOrEqual(10);
  });

  it('mismatched filing arrays are a failure', async () => {
    const body = fixture('edgar-submissions.json') as { filings: { recent: { form: string[] } } };
    body.filings.recent.form.pop();
    const ctx = stub(body);
    const r = await edgar({ clock: ctx.clock, userAgent: 'Example Org admin@example.org' }).fetch({ cik: '320193' }, ctx);
    expect(r.ok ? 'OK' : r.error.code).toBe('UPSTREAM_ERROR');
  });
});

describe('client identity', () => {
  it('every keyless connector identifies itself honestly as candor-mcp', async () => {
    const cases: [string, (ctx: Stub) => Promise<unknown>, string][] = [
      ['worldbank', (ctx) => worldBank({ clock: ctx.clock }).fetch({ country: 'US', indicator: 'NY.GDP.MKTP.CD' }, ctx), 'worldbank-gdp-us.json'],
      ['imf', (ctx) => imf({ clock: ctx.clock }).fetch({ indicator: 'NGDP_RPCH', country: 'USA' }, ctx), 'imf-ngdp-rpch.json'],
      ['bls', (ctx) => bls({ clock: ctx.clock }).fetch({ seriesId: 'CUUR0000SA0' }, ctx), 'bls-cpi.json'],
    ];
    for (const [name, call, fx] of cases) {
      const ctx = stub(fixture(fx));
      await call(ctx);
      expect(ctx.calls[0]?.headers['user-agent'], name).toMatch(/^candor-mcp\//);
    }
  });
});

describe('caching and terms', () => {
  it('a repeat query within the TTL is served from cache', async () => {
    const ctx = stub(fixture('worldbank-gdp-us.json'));
    const c = worldBank({ clock: ctx.clock });
    await c.fetch({ country: 'US', indicator: 'NY.GDP.MKTP.CD' }, ctx);
    await c.fetch({ country: 'US', indicator: 'NY.GDP.MKTP.CD' }, ctx);
    expect(ctx.calls).toHaveLength(1);
  });

  it('no official source is enabled in the paid tier until its terms are audited (docs/data-source-terms.md)', () => {
    for (const c of [worldBank(), imf(), oecd(), bls(), fred(), edgar()]) {
      expect(connectorEnabled(c, 'paid'), c.id).toBe(false);
      expect(connectorEnabled(c, 'local'), c.id).toBe(true);
    }
  });
});
