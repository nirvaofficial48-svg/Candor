/**
 * Manual smoke run against the live APIs (plan 03 Task 3, step 4). Not part of CI:
 *   pnpm --filter mcp-server exec vitest run --config vitest.live.config.ts
 * Keyless sources only; FRED, BLS v2 and EDGAR need an API key or contact in the configuration.
 */
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { systemClock, type ConnectorContext } from '../../src/connectors/base.js';
import { bls } from '../../src/connectors/bls.js';
import { imf } from '../../src/connectors/imf.js';
import { oecd } from '../../src/connectors/oecd.js';
import { worldBank } from '../../src/connectors/worldBank.js';
import { baseRateGet } from '../../src/tools/baseRate.js';
import { createCitationVerifier } from '../../src/tools/citation.js';
import { createCodeVerify } from '../../src/tools/codeVerify.js';
import { createEvidenceSearch } from '../../src/tools/evidence.js';
import { createForecastLookup } from '../../src/tools/forecast.js';

const ctx: ConnectorContext = { fetch: (url, init) => fetch(url, init), clock: systemClock };

function show(name: string, r: unknown): void {
  console.log(`LIVE ${name}: ${JSON.stringify(r).slice(0, 600)}`);
}

describe('live smoke: tools (plan 03 Task 5)', { timeout: 120_000 }, () => {
  it('forecast: US GDP growth from IMF WEO and World Bank GEP, side by side', async () => {
    const r = await createForecastLookup(ctx)({ topic: 'gdp growth', geography: 'USA' });
    show('forecast', r);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.forecasts.length + r.data.unavailable.length).toBe(2);
  });

  it('evidence: OpenAlex search returns untrusted-wrapped works', async () => {
    const r = await createEvidenceSearch(ctx)({ query: 'restaurant survival rates' });
    show('evidence', r);
    expect(r.ok).toBe(true);
  });

  it('base rate: curated Eurostat cell', () => {
    const r = baseRateGet({ referenceClass: 'coffee shop in France', metric: '3-year survival' }, systemClock);
    show('baserate', r);
    expect(r.ok).toBe(true);
  });
});

describe('live smoke: citations (plan 03 Task 6)', { timeout: 120_000 }, () => {
  const cases: [string, Parameters<ReturnType<typeof createCitationVerifier>>[0], string][] = [
    ['ok', { doi: '10.1111/j.1468-2257.2005.00284.x', year: 2005 }, 'verified'],
    ['typo', { doi: '10.1111/j.1468-2257.2005.00284.xx' }, 'not_found'],
    ['retracted', { doi: '10.1016/S0140-6736(97)11096-0' }, 'retracted'],
    ['preprint', { doi: '10.1101/2020.03.22.002386' }, 'preprint_published'],
    ['title-wrong-year', { title: 'A Note on Small Business Survival Rates in Rural Areas: The Case of Washington State', year: 2009 }, 'mismatch'],
  ];
  for (const [name, q, expected] of cases) {
    it(`citation ${name} → ${expected}`, async () => {
      const r = await createCitationVerifier(ctx)(q);
      show(`citation-${name}`, r);
      expect(r.ok && r.data.status).toBe(expected);
    });
  }
});

describe('live smoke: code verification on a real project (plan 03 Task 7)', { timeout: 300_000 }, () => {
  it('runs the constitution package typecheck and tests through its own pnpm scripts', async () => {
    const repo = fileURLToPath(new URL('../../../../', import.meta.url));
    const verify = createCodeVerify({ transport: 'stdio', allowedRoots: [repo] });
    const r = await verify({ projectDir: `${repo}packages/constitution`, commands: ['typecheck', 'test'], timeoutMs: 240_000 });
    show('codeverify', r.ok ? { ...r.data, results: r.data.results.map((x) => ({ ...x, outputTail: x.outputTail.text.slice(-300) })) } : r);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.results.map((x) => x.exitCode)).toEqual([0, 0]);
  });
});

describe('live smoke', { timeout: 120_000 }, () => {
  it('World Bank: US GDP', async () => {
    const r = await worldBank().fetch({ country: 'US', indicator: 'NY.GDP.MKTP.CD' }, ctx);
    show('worldbank', r);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.value.points.length).toBeGreaterThan(10);
  });

  it('World Bank: invalid indicator is a failure', async () => {
    const r = await worldBank().fetch({ country: 'US', indicator: 'NOT.A.CODE' }, ctx);
    show('worldbank-invalid', r);
    expect(r.ok).toBe(false);
  });

  it('IMF: US real GDP growth with projections flagged', async () => {
    const r = await imf().fetch({ indicator: 'NGDP_RPCH', country: 'USA' }, ctx);
    show('imf', r);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.value.points.some((p) => p.projection === true)).toBe(true);
  });

  it('OECD: a fully specified CLI series', async () => {
    const r = await oecd().fetch({ dataflow: 'OECD.SDD.STES,DSD_STES@DF_CLI', key: 'USA.M.LI.IX._Z.AA.IX._Z.H', startPeriod: '2025-01' }, ctx);
    show('oecd', r);
    expect(r.ok).toBe(true);
  });

  it('OECD: an ambiguous key is refused, not blended', async () => {
    const r = await oecd().fetch({ dataflow: 'OECD.SDD.STES,DSD_STES@DF_CLI', key: 'USA.M.LI.......', startPeriod: '2025-06' }, ctx);
    show('oecd-ambiguous', r);
    expect(r.ok).toBe(false);
  });

  it('BLS v1: CPI-U all items', async () => {
    const r = await bls().fetch({ seriesId: 'CUUR0000SA0' }, ctx);
    show('bls', r);
    expect(r.ok).toBe(true);
  });

  it('BLS v1: invalid series is NOT_FOUND', async () => {
    const r = await bls().fetch({ seriesId: 'NOTASERIES' }, ctx);
    show('bls-invalid', r);
    expect(r.ok).toBe(false);
  });
});
