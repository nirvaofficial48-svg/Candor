import { describe, expect, it } from 'vitest';
import { createRng } from '../src/core/random.js';
import {
  MAX_TRIALS,
  percentile,
  sampleDistribution,
  simMonteCarlo,
  spearman,
  type SimInput,
  type SimRequest,
} from '../src/tools/simulate.js';

// Reference values computed independently with numpy 2.5.5 / scipy 1.18.1 on 2026-12-10:
//   scipy.stats.norm.ppf([.05,.25,.5,.75,.95], 100, 10) -> 83.551464, 93.255102, 100, 106.744898, 116.448536
//   numpy.percentile(1..10, [5,25,50,75,95])            -> 1.45, 3.25, 5.5, 7.75, 9.55
//   scipy.stats.spearmanr([3,1,4,1,5,9,2,6,5,3], [2,7,1,8,2,8,1,8,2,8]) -> 0.13471506281091267
//   exp(0.5 + 0.25**2 / 2)                               -> 1.7010573018484008
const NORM_PPF = { p5: 83.551464, p25: 93.255102, p50: 100, p75: 106.744898, p95: 116.448536 };

const user = (dist: SimInput['dist']): SimInput => ({ dist, origin: 'user' });
const fixed = (value: number): SimInput => ({ dist: { kind: 'fixed', value }, origin: 'user' });

function passThrough(start: SimInput, trials: number, seed = 7): SimRequest {
  // growth with 0 months returns `start` unchanged, so the output distribution is the input distribution.
  return { model: 'growth', inputs: { start, monthlyGrowthRate: fixed(0), months: fixed(0) }, trials, seed };
}

function data<T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error.message}`);
  return r.data;
}

describe('reference math', () => {
  it('percentile matches numpy linear interpolation', () => {
    const xs = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
    const got = [5, 25, 50, 75, 95].map((q) => percentile([...xs].sort((a, b) => a - b), q));
    expect(got[0]).toBeCloseTo(1.45, 12);
    expect(got[1]).toBeCloseTo(3.25, 12);
    expect(got[2]).toBeCloseTo(5.5, 12);
    expect(got[3]).toBeCloseTo(7.75, 12);
    expect(got[4]).toBeCloseTo(9.55, 12);
  });

  it('spearman matches scipy, including ties', () => {
    expect(spearman([3, 1, 4, 1, 5, 9, 2, 6, 5, 3], [2, 7, 1, 8, 2, 8, 1, 8, 2, 8])).toBeCloseTo(0.13471506281091267, 12);
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1, 12);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1, 12);
  });

  it('normal(100,10) p50 within 0.5 of 100 at 100k trials, and every percentile near scipy', () => {
    const out = data(simMonteCarlo(passThrough(user({ kind: 'normal', mean: 100, sd: 10 }), 100_000)));
    expect(Math.abs(out.percentiles.p50 - 100)).toBeLessThan(0.5);
    for (const k of ['p5', 'p25', 'p75', 'p95'] as const) expect(Math.abs(out.percentiles[k] - NORM_PPF[k])).toBeLessThan(0.5);
  });

  it('lognormal mean matches exp(mu+sigma^2/2) within 1%', () => {
    const rng = createRng(11);
    let sum = 0;
    const n = 100_000;
    for (let i = 0; i < n; i++) sum += sampleDistribution({ kind: 'lognormal', mu: 0.5, sigma: 0.25 }, rng);
    expect(Math.abs(sum / n - 1.7010573018484008) / 1.7010573018484008).toBeLessThan(0.01);
  });

  it('uniform and triangular sample means match their formulas within 1%', () => {
    const rng = createRng(3);
    let u = 0;
    let t = 0;
    const n = 100_000;
    for (let i = 0; i < n; i++) {
      u += sampleDistribution({ kind: 'uniform', min: 10, max: 30 }, rng);
      t += sampleDistribution({ kind: 'triangular', min: 10, mode: 20, max: 60 }, rng);
    }
    expect(Math.abs(u / n - 20) / 20).toBeLessThan(0.01);
    expect(Math.abs(t / n - 30) / 30).toBeLessThan(0.01);
  });
});

describe('simMonteCarlo', () => {
  const runway: SimRequest = {
    model: 'runway',
    inputs: {
      cash: user({ kind: 'uniform', min: 95_000, max: 105_000 }),
      monthlyCosts: { dist: { kind: 'triangular', min: 6_000, mode: 10_000, max: 20_000 }, origin: 'assumption' },
      monthlyRevenue: fixed(2_000),
    },
    target: 12,
    trials: 20_000,
    seed: 42,
  };

  it('same seed gives identical output, a different seed does not', () => {
    expect(simMonteCarlo(runway)).toEqual(simMonteCarlo(runway));
    expect(data(simMonteCarlo({ ...runway, seed: 43 })).percentiles).not.toEqual(data(simMonteCarlo(runway)).percentiles);
  });

  it('a run without a seed reports the seed it used, so it can be reproduced', () => {
    const first = data(simMonteCarlo({ ...runway, seed: undefined }));
    expect(Number.isInteger(first.seed)).toBe(true);
    expect(data(simMonteCarlo({ ...runway, seed: first.seed }))).toEqual(first);
  });

  it('runway: months = cash / (costs - revenue), with probability of reaching the target', () => {
    const exact = data(simMonteCarlo({
      model: 'runway',
      inputs: { cash: fixed(60_000), monthlyCosts: fixed(12_000), monthlyRevenue: fixed(2_000) },
      target: 6,
      trials: 100,
      seed: 1,
    }));
    expect(exact.percentiles.p50).toBe(6);
    expect(exact.probabilityOfSuccess).toBe(1);
    const r = data(simMonteCarlo(runway));
    expect(r.probabilityOfSuccess).toBeGreaterThan(0);
    expect(r.probabilityOfSuccess).toBeLessThan(1);
    expect(r.trials).toBe(20_000);
  });

  it('runway with revenue covering costs is capped and says so, never Infinity', () => {
    const r = data(simMonteCarlo({
      model: 'runway',
      inputs: { cash: fixed(1_000), monthlyCosts: fixed(500), monthlyRevenue: fixed(800) },
      trials: 100,
      seed: 1,
    }));
    expect(Number.isFinite(r.percentiles.p95)).toBe(true);
    expect(r.notes.join(' ')).toMatch(/cap/i);
  });

  it('income: savings = (income - expenses) * months', () => {
    const r = data(simMonteCarlo({
      model: 'income',
      inputs: { monthlyIncome: fixed(4_000), monthlyExpenses: fixed(3_500), months: fixed(12) },
      target: 5_000,
      trials: 100,
      seed: 1,
    }));
    expect(r.percentiles.p50).toBe(6_000);
    expect(r.probabilityOfSuccess).toBe(1);
  });

  it('growth: start * (1 + rate) ^ months', () => {
    const r = data(simMonteCarlo({
      model: 'growth',
      inputs: { start: fixed(1_000), monthlyGrowthRate: fixed(0.1), months: fixed(2) },
      trials: 100,
      seed: 1,
    }));
    expect(r.percentiles.p50).toBeCloseTo(1_210, 9);
  });

  it('sensitivity ranks the input with largest variance share first', () => {
    const r = data(simMonteCarlo(runway));
    expect(r.sensitivity[0]?.input).toBe('monthlyCosts');
    expect(Math.abs(r.sensitivity[0]?.spearman ?? 0)).toBeGreaterThan(Math.abs(r.sensitivity[1]?.spearman ?? 1));
    expect(r.sensitivity.map((s) => s.input)).not.toContain('monthlyRevenue'); // fixed inputs have no variance
  });

  it('every output lists each input with its origin', () => {
    expect(data(simMonteCarlo(runway)).assumptions).toEqual([
      { input: 'cash', origin: 'user' },
      { input: 'monthlyCosts', origin: 'assumption' },
      { input: 'monthlyRevenue', origin: 'user' },
    ]);
  });

  it('input without origin tag rejected', () => {
    const bad = { ...runway, inputs: { ...runway.inputs, cash: { dist: { kind: 'fixed', value: 1 } } } } as unknown as SimRequest;
    const r = simMonteCarlo(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('INVALID_INPUT');
  });

  it('trials > 200000 rejected; default is 10000', () => {
    expect(MAX_TRIALS).toBe(200_000);
    const r = simMonteCarlo({ ...runway, trials: 200_001 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/200,?000/);
    expect(data(simMonteCarlo({ ...runway, trials: undefined })).trials).toBe(10_000);
  });

  it('rejects zero variance, negative cash, missing or unknown inputs, and probabilities outside [0,1]', () => {
    const cases: SimRequest[] = [
      { ...runway, inputs: { ...runway.inputs, cash: user({ kind: 'normal', mean: 100_000, sd: 0 }) } },
      { ...runway, inputs: { ...runway.inputs, cash: fixed(-5_000) } },
      { ...runway, inputs: { cash: fixed(1), monthlyCosts: fixed(1) } },
      { ...runway, inputs: { ...runway.inputs, mood: fixed(1) } },
      { ...runway, inputs: { ...runway.inputs, cash: user({ kind: 'uniform', min: 5, max: 5 }) } },
      { ...runway, inputs: { ...runway.inputs, cash: user({ kind: 'triangular', min: 1, mode: 9, max: 5 }) } },
      { ...runway, inputs: { ...runway.inputs, cash: fixed(Number.NaN) } },
      { ...runway, target: Number.POSITIVE_INFINITY },
      { model: 'growth', inputs: { start: fixed(1), monthlyGrowthRate: fixed(-1.5), months: fixed(3) }, trials: 100 },
    ];
    for (const c of cases) {
      const r = simMonteCarlo(c);
      expect(r.ok, JSON.stringify(c.inputs)).toBe(false);
      if (!r.ok) {
        expect(r.error.code).toBe('INVALID_INPUT');
        expect(r.error.message.length).toBeGreaterThan(10);
      }
    }
  });

  it('notes how many trials hit a bound instead of silently clipping', () => {
    const r = data(simMonteCarlo({
      model: 'runway',
      inputs: { cash: user({ kind: 'normal', mean: 1_000, sd: 2_000 }), monthlyCosts: fixed(500), monthlyRevenue: fixed(0) },
      trials: 1_000,
      seed: 5,
    }));
    expect(r.notes.join(' ')).toMatch(/cash.*below 0/i);
  });
});
