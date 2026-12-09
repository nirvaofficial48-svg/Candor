import { describe, expect, it } from 'vitest';
import { BASE_RATE_METRICS, baseRateGet, baseRateTable } from '../src/tools/baseRate.js';
import { clockAt } from './helpers.js';

const NOW = clockAt(Date.parse('2026-12-10T03:00:00Z'));

describe('baseRateGet', () => {
  it('matches a plain-language reference class to the official cell, with sample size and period', () => {
    const r = baseRateGet({ referenceClass: 'opening a restaurant in Germany', metric: 'survival-3y' }, NOW);
    if (!r.ok) throw new Error(r.error.message);
    const v = r.data.value;
    expect(v.rate).toBeCloseTo(0.5423, 10);
    expect(v.sampleSize).toBe(16560);
    expect(v.period).toBe('enterprises born in 2021, still active in 2024');
    expect(v.matched).toMatch(/Accommodation and food service activities.*Germany/);
    expect(r.data.provenance[0]).toMatchObject({ kind: 'sourced', asOf: '2026-10-23' });
    expect(r.data.provenance[0]?.url).toContain('ec.europa.eu/eurostat');
  });

  it('passes on the source flag in plain words', () => {
    const r = baseRateGet({ referenceClass: 'restaurant, Germany', metric: 'survival-3y' }, NOW);
    expect(r.ok && r.data.value.caveats.join(' ')).toMatch(/break in time series/);
  });

  it('without a country it uses the EU-27 aggregate and says so', () => {
    const r = baseRateGet({ referenceClass: 'new business', metric: 'survival-3y' }, NOW);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.value.rate).toBeCloseTo(0.5718, 10);
    expect(r.data.value.caveats.join(' ')).toMatch(/no country was given.*EU-27/i);
  });

  it('unknown reference class → NO_BASE_RATE with suggestions, never a guess', () => {
    for (const referenceClass of ['biotech startup in Japan', 'quantum widgets', '']) {
      const r = baseRateGet({ referenceClass, metric: 'survival-3y' }, NOW);
      expect(r.ok ? 'OK' : r.error.code, referenceClass).toBe('NO_BASE_RATE');
      if (!r.ok) expect(r.error.message).toMatch(/available/i);
    }
  });

  it('a country with no data is NO_BASE_RATE, not silently swapped for another', () => {
    const r = baseRateGet({ referenceClass: 'restaurant in the United States', metric: 'survival-3y' }, NOW);
    expect(r.ok ? 'OK' : r.error.code).toBe('NO_BASE_RATE');
    if (!r.ok) expect(r.error.message).toMatch(/Germany|EU-27/);
  });

  it('unknown metric → NO_BASE_RATE listing the metrics', () => {
    const r = baseRateGet({ referenceClass: 'restaurant in Germany', metric: 'profit margin' }, NOW);
    expect(r.ok ? 'OK' : r.error.code).toBe('NO_BASE_RATE');
    if (!r.ok) for (const m of BASE_RATE_METRICS) expect(r.error.message).toContain(m);
  });

  it('base rate caveats are always present', () => {
    const table = baseRateTable();
    expect(table.length).toBeGreaterThan(100);
    for (const e of table) {
      expect(e.caveats.length, e.matched).toBeGreaterThanOrEqual(2);
      expect(e.rate).toBeGreaterThan(0);
      expect(e.rate).toBeLessThanOrEqual(1);
    }
  });

  it('curated data older than a year is called out', () => {
    const later = clockAt(Date.parse('2028-06-01T00:00:00Z'));
    const r = baseRateGet({ referenceClass: 'restaurant in Germany', metric: 'survival-3y' }, later);
    expect(r.ok && r.data.value.caveats.join(' ')).toMatch(/last refreshed/);
  });
});
