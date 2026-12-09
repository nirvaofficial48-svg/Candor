import { describe, expect, it } from 'vitest';
import { createForecastLookup, FORECAST_TOPICS } from '../src/tools/forecast.js';
import { fixture, routed } from './helpers.js';

const DEC_2026 = Date.parse('2026-12-10T03:00:00Z');
const MAR_2028 = Date.parse('2028-03-01T00:00:00Z');

const IMF_DATA = 'datamapper/api/v1/NGDP_RPCH';
const IMF_META = 'datamapper/api/v1/indicators';
const WB_GEP = 'indicator/NYGDPMKTPKDZ';

function gdpRoutes(): [string, unknown][] {
  return [
    [IMF_META, fixture('imf-indicators.json')],
    [IMF_DATA, fixture('imf-ngdp-rpch.json')],
    [WB_GEP, fixture('worldbank-gep-usa.json')],
  ];
}

describe('forecastLookup', () => {
  it('returns each institution separately with its publication date', async () => {
    const ctx = routed(gdpRoutes(), DEC_2026);
    const r = await createForecastLookup(ctx)({ topic: 'GDP growth', geography: 'USA', horizon: '2027' });
    if (!r.ok) throw new Error(r.error.message);
    const byInst = Object.fromEntries(r.data.forecasts.map((f) => [f.value.institution, f]));
    expect(Object.keys(byInst).sort()).toEqual(['IMF World Economic Outlook (October 2026)', 'World Bank Global Economic Prospects']);
    const imf = byInst['IMF World Economic Outlook (October 2026)'];
    const wb = byInst['World Bank Global Economic Prospects'];
    expect(imf?.value).toMatchObject({ publishedOn: '2026-10-08', horizon: '2027', value: 2.3, unit: 'annual percent change', outdated: false });
    expect(imf?.value.measure?.text).toBe('Real GDP growth');
    expect(wb?.value).toMatchObject({ publishedOn: '2026-06-11', horizon: '2027', value: 2.1, outdated: false });
    expect(wb?.value.measure?.text).toMatch(/2010-19 prices/);
    for (const f of r.data.forecasts) {
      expect(f.provenance[0]).toMatchObject({ kind: 'sourced' });
      expect(f.provenance[0]?.url).toMatch(/^https:\/\//);
    }
  });

  it('forecasts published more than 18 months ago are flagged outdated', async () => {
    const ctx = routed(gdpRoutes(), MAR_2028);
    const r = await createForecastLookup(ctx)({ topic: 'gdp growth', geography: 'USA', horizon: '2028' });
    if (!r.ok) throw new Error(r.error.message);
    const flags = Object.fromEntries(r.data.forecasts.map((f) => [f.value.institution, f.value.outdated]));
    expect(flags['IMF World Economic Outlook (October 2026)']).toBe(false); // ~17 months
    expect(flags['World Bank Global Economic Prospects']).toBe(true); // ~20.5 months
    expect(r.data.notes.join(' ')).toMatch(/outdated/);
  });

  it('reports the disagreement range and never averages', async () => {
    const ctx = routed(gdpRoutes(), DEC_2026);
    const r = await createForecastLookup(ctx)({ topic: 'gdp growth', geography: 'USA', horizon: '2027' });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.disagreement?.value).toMatchObject({ min: 2.1, max: 2.3 });
    expect(r.data.disagreement?.value.note).toMatch(/different/i);
    expect(r.data.disagreement?.provenance[0]?.kind).toBe('computed');
    const text = JSON.stringify(r.data);
    expect(text).not.toMatch(/"(mean|average|avg|consensus)"/i);
    expect(text).not.toContain('2.2'); // the midpoint of 2.1 and 2.3 must not appear
  });

  it('one institution failing is reported, not hidden, and the other is still returned', async () => {
    const ctx = routed([[IMF_META, fixture('imf-indicators.json')], [IMF_DATA, fixture('imf-ngdp-rpch.json')], [WB_GEP, { oops: true }, 503]], DEC_2026);
    const r = await createForecastLookup(ctx)({ topic: 'gdp growth', geography: 'USA', horizon: '2027' });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.forecasts).toHaveLength(1);
    expect(r.data.unavailable).toEqual([expect.objectContaining({ institution: 'World Bank Global Economic Prospects' })]);
    expect(r.data.disagreement).toBeUndefined();
  });

  it('a horizon the source marks as an observation is not presented as a forecast', async () => {
    const ctx = routed(gdpRoutes(), DEC_2026);
    const r = await createForecastLookup(ctx)({ topic: 'gdp growth', geography: 'USA', horizon: '2024' });
    expect(r.ok && r.data.forecasts.some((f) => f.value.institution.startsWith('IMF'))).toBe(false);
    if (r.ok) expect(r.data.unavailable.map((u) => u.reason).join(' ')).toMatch(/not a forecast/);
  });

  it('inflation has one institution, so there is no disagreement field', async () => {
    const body = { values: { PCPIPCH: { USA: { '2025': 2.7, '2026': 2.5, '2027': 2.2 } } } };
    const ctx = routed([[IMF_META, fixture('imf-indicators.json')], ['datamapper/api/v1/PCPIPCH', body]], DEC_2026);
    const r = await createForecastLookup(ctx)({ topic: 'inflation', geography: 'USA', horizon: '2027' });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.forecasts.map((f) => f.value.value)).toEqual([2.2]);
    expect(r.data.disagreement).toBeUndefined();
  });

  it('defaults the horizon to next calendar year and says so', async () => {
    const ctx = routed(gdpRoutes(), DEC_2026);
    const r = await createForecastLookup(ctx)({ topic: 'gdp growth', geography: 'USA' });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.forecasts.every((f) => f.value.horizon === '2027')).toBe(true);
    expect(r.data.notes.join(' ')).toMatch(/no horizon given/);
  });

  it('unknown topic → NOT_FOUND listing supported topics; missing geography → INVALID_INPUT', async () => {
    const ctx = routed([], DEC_2026);
    const look = createForecastLookup(ctx);
    const a = await look({ topic: 'price of eggs', geography: 'USA' });
    expect(a.ok ? 'OK' : a.error.code).toBe('NOT_FOUND');
    if (!a.ok) for (const t of FORECAST_TOPICS) expect(a.error.message).toContain(t);
    const b = await look({ topic: 'inflation' });
    expect(b.ok ? 'OK' : b.error.code).toBe('INVALID_INPUT');
    expect(ctx.calls).toHaveLength(0);
  });
});
