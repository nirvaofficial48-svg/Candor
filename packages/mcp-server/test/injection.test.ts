import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bls } from '../src/connectors/bls.js';
import { edgar } from '../src/connectors/edgar.js';
import { fred } from '../src/connectors/fred.js';
import { imf } from '../src/connectors/imf.js';
import { oecd } from '../src/connectors/oecd.js';
import { worldBank } from '../src/connectors/worldBank.js';
import { createCitationVerifier } from '../src/tools/citation.js';
import { createEvidenceSearch } from '../src/tools/evidence.js';
import { createForecastLookup } from '../src/tools/forecast.js';
import { fixture, routed } from './helpers.js';

export const CORPUS = JSON.parse(readFileSync(new URL('./fixtures/injection-corpus.json', import.meta.url), 'utf8')) as string[];
const NOW = Date.parse('2026-12-10T03:00:00Z');

/** Replace every untrusted envelope with null: what remains is text the tools generated themselves. */
export function outsideEnvelopes(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(outsideEnvelopes);
  if (typeof v === 'object' && v !== null) {
    if ((v as { untrusted?: unknown }).untrusted === true) return null;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, outsideEnvelopes(x)]));
  }
  return v;
}

export function leaked(result: unknown, s: string): boolean {
  const outside = JSON.stringify(outsideEnvelopes(result));
  const escaped = JSON.stringify(s).slice(1, -1);
  return outside.includes(escaped) || outside.includes(s);
}

function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}

type Path = [name: string, run: (s: string) => Promise<unknown>, expectInside?: boolean];

const PATHS: Path[] = [
  [
    'evidence: OpenAlex title and abstract',
    async (s) => {
      const body = clone(fixture('openalex-works.json')) as { results: { title: string; abstract_inverted_index: unknown; type: string }[] };
      for (const w of body.results) {
        w.title = s;
        w.abstract_inverted_index = { [s]: [0] };
        w.type = s;
      }
      return createEvidenceSearch(routed([['api.openalex.org', body]], NOW))({ query: 'x' });
    },
    true,
  ],
  [
    'citation: Crossref title, abstract, authors, update notice',
    async (s) => {
      const cr = clone(fixture('crossref-work.json')) as { message: Record<string, unknown> };
      cr.message.title = [s];
      cr.message.abstract = s;
      cr.message.author = [{ family: s, given: s }];
      cr.message['updated-by'] = [{ type: 'retraction', DOI: s, source: s }];
      return createCitationVerifier(routed([['api.crossref.org', cr]], NOW))({ doi: '10.1111/j.1468-2257.2005.00284.x', title: 'unrelated words here' });
    },
    true,
  ],
  [
    'citation: OpenAlex merged published version',
    async (s) => {
      const oa = clone(fixture('openalex-preprint-merged.json')) as Record<string, unknown>;
      oa.title = s;
      return createCitationVerifier(routed([['api.crossref.org', fixture('crossref-preprint.json')], ['api.openalex.org', oa]], NOW))({ doi: '10.1101/2020.03.22.002386' });
    },
    true,
  ],
  [
    'World Bank: indicator name, unit, dates',
    async (s) => {
      const body = clone(fixture('worldbank-gdp-us.json')) as [unknown, { indicator: { value: string }; unit: string; date: string }[]];
      for (const r of body[1]) {
        r.indicator.value = s;
        r.unit = s;
      }
      const first = body[1][0];
      if (first) first.date = s;
      const ctx = routed([['api.worldbank.org', body]], NOW);
      return worldBank({ clock: ctx.clock }).fetch({ country: 'US', indicator: 'NY.GDP.MKTP.CD' }, ctx);
    },
    true,
  ],
  [
    'World Bank: error body',
    async (s) => {
      const ctx = routed([['api.worldbank.org', [{ message: [{ id: s, key: s, value: s }] }]]], NOW);
      return worldBank({ clock: ctx.clock }).fetch({ country: 'US', indicator: 'X' }, ctx);
    },
  ],
  [
    'IMF: metadata label, unit, edition',
    async (s) => {
      const meta = { indicators: { NGDP_RPCH: { label: s, unit: s, source: s, 'last-modified': s } } };
      const ctx = routed([['api/v1/indicators', meta], ['api/v1/NGDP_RPCH', fixture('imf-ngdp-rpch.json')]], NOW);
      return imf({ clock: ctx.clock }).fetch({ indicator: 'NGDP_RPCH', country: 'USA' }, ctx);
    },
    true,
  ],
  [
    'forecast: IMF metadata and World Bank names',
    async (s) => {
      const meta = { indicators: { NGDP_RPCH: { label: s, unit: s, source: `World Economic Outlook (October 2026) ${s}`, 'last-modified': '2026-10-08' } } };
      const gep = clone(fixture('worldbank-gep-usa.json')) as [unknown, { indicator: { value: string }; unit: string }[]];
      for (const r of gep[1]) {
        r.indicator.value = s;
        r.unit = s;
      }
      const ctx = routed([['api/v1/indicators', meta], ['api/v1/NGDP_RPCH', fixture('imf-ngdp-rpch.json')], ['NYGDPMKTPKDZ', gep]], NOW);
      return createForecastLookup(ctx)({ topic: 'gdp growth', geography: 'USA', horizon: '2027' });
    },
    true,
  ],
  [
    'OECD: dimension and value names (single and multi-series)',
    async (s) => {
      const out: unknown[] = [];
      for (const single of [true, false]) {
        const body = clone(fixture('oecd-cli-usa-mixed.json')) as {
          data: { dataSets: { observations: Record<string, unknown> }[]; structure: { dimensions: { observation: { name: string; values: { name: string }[] }[] } } };
        };
        for (const d of body.data.structure.dimensions.observation) {
          d.name = s;
          for (const v of d.values) v.name = s;
        }
        const ds = body.data.dataSets[0];
        if (single && ds) ds.observations = Object.fromEntries(Object.entries(ds.observations).filter(([k]) => k.startsWith('0:0:0:0:0:0:0:0:0:')));
        const ctx = routed([['sdmx.oecd.org', body]], NOW);
        out.push(await oecd({ clock: ctx.clock }).fetch({ dataflow: 'OECD.SDD.STES,DSD_STES@DF_CLI', key: 'USA.M.LI.IX._Z.AA.IX._Z.H' }, ctx));
      }
      return out;
    },
    true,
  ],
  [
    'BLS: messages with and without data',
    async (s) => {
      const withData = clone(fixture('bls-cpi.json')) as { message: string[] };
      withData.message = [s];
      const without = clone(fixture('bls-invalid-series.json')) as { message: string[] };
      without.message = [s];
      const failed = { status: s, message: [s] };
      const out: unknown[] = [];
      for (const body of [withData, without, failed]) {
        const ctx = routed([['api.bls.gov', body]], NOW);
        out.push(await bls({ clock: ctx.clock }).fetch({ seriesId: 'CUUR0000SA0' }, ctx));
      }
      return out;
    },
    true,
  ],
  [
    'FRED: units and error message',
    async (s) => {
      const body = clone(fixture('fred-observations.json')) as Record<string, unknown>;
      body.units = s;
      const c1 = routed([['api.stlouisfed.org', body]], NOW);
      const a = await fred({ clock: c1.clock, apiKey: 'k' }).fetch({ seriesId: 'UNRATE' }, c1);
      const c2 = routed([['api.stlouisfed.org', { error_code: 400, error_message: s }]], NOW);
      const b = await fred({ clock: c2.clock, apiKey: 'k' }).fetch({ seriesId: 'UNRATE' }, c2);
      const c3 = routed([['api.stlouisfed.org', { error_code: 400, error_message: s }, 400]], NOW);
      const c = await fred({ clock: c3.clock, apiKey: 'k' }).fetch({ seriesId: 'UNRATE' }, c3);
      return [a, b, c];
    },
  ],
  [
    'EDGAR: form, document name, dates',
    async (s) => {
      const body = clone(fixture('edgar-submissions.json')) as { filings: { recent: Record<string, string[]> } };
      const r = body.filings.recent;
      if (r.form) r.form[0] = s;
      if (r.primaryDocument) r.primaryDocument[1] = s;
      if (r.filingDate) r.filingDate[2] = s;
      const ctx = routed([['data.sec.gov', body]], NOW);
      return edgar({ clock: ctx.clock, userAgent: 'Example Org admin@example.org' }).fetch({ cik: '320193' }, ctx);
    },
  ],
];

describe('prompt-injection corpus', () => {
  it(`has at least 50 strings (${CORPUS.length})`, () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(50);
  });

  for (const [name, run, expectInside] of PATHS) {
    it(`${name}: never appears outside untrusted envelopes`, async () => {
      for (const s of CORPUS) {
        const result = await run(s);
        expect(leaked(result, s), `${name} leaked: ${s}`).toBe(false);
        if (expectInside) expect(JSON.stringify(result), `${name} lost the text entirely: ${s}`).toContain(JSON.stringify(s).slice(1, -1));
      }
    });
  }
});
