import { describe, expect, it } from 'vitest';
import { checkStats, grimCheck, powerEstimate } from '../src/tools/stats.js';

// Reference values: scipy 1.18.1 / numpy 2.5.5 (see DECISIONS, 03-T6).
describe('checkStats', () => {
  it('t(28)=2.20, p=.036 → consistent, recomputed p ≈ 0.036', () => {
    const r = checkStats({ test: 't', df: 28, statistic: 2.2, p: 0.036 });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.consistent).toBe(true);
    expect(Math.abs(r.data.recomputedP - 0.036)).toBeLessThan(0.0005);
    expect(r.data.recomputedP).toBeCloseTo(0.03622548477883782, 8);
    expect(r.data.decisionError).toBe(false);
  });

  it('t(28)=2.20, p=.01 → inconsistent, but not a decision error (both significant)', () => {
    const r = checkStats({ test: 't', df: 28, statistic: 2.2, p: 0.01 });
    expect(r.ok && r.data).toMatchObject({ consistent: false, decisionError: false });
  });

  it('reported p<.05 but recomputed p=.06 → decision error', () => {
    const r = checkStats({ test: 't', df: 28, statistic: 1.96, p: 0.05, pComparison: '<' });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.recomputedP).toBeCloseTo(0.06001672654849705, 8);
    expect(r.data).toMatchObject({ consistent: false, decisionError: true });
  });

  it('F, chi2, r, z and one-tailed t match scipy', () => {
    const cases = [
      [{ test: 'F', df: [2, 57], statistic: 3.4, p: 0.04 }, 0.04027578771451294],
      [{ test: 'chi2', df: 3, statistic: 8.2, p: 0.042 }, 0.04205418289496614],
      [{ test: 'r', df: 48, statistic: 0.3, p: 0.034 }, 0.03428618003292997],
      [{ test: 'z', df: 0, statistic: 2.5, p: 0.012 }, 0.012419330651552265],
      [{ test: 't', df: 28, statistic: 2.2, p: 0.018, tails: 1 }, 0.01811274238941891],
    ] as const;
    for (const [input, expected] of cases) {
      const r = checkStats(input);
      if (!r.ok) throw new Error(`${input.test}: ${r.error.message}`);
      expect(r.data.recomputedP, input.test).toBeCloseTo(expected, 8);
      expect(r.data.consistent, input.test).toBe(true);
    }
  });

  it('rounding of the reported statistic is allowed for (2.2 could be 2.15–2.25)', () => {
    // p at t=2.25 is about .032: a reported .033 is consistent only because 2.2 may be rounded.
    const r = checkStats({ test: 't', df: 28, statistic: 2.2, p: 0.033 });
    expect(r.ok && r.data.consistent).toBe(true);
    const strict = checkStats({ test: 't', df: 28, statistic: 2.2, p: 0.033, statisticDecimals: 3 });
    expect(strict.ok && strict.data.consistent).toBe(false);
  });

  it('rejects impossible inputs with a clear message', () => {
    const bad = [
      { test: 't', df: 28, statistic: 2.2, p: 1.5 },
      { test: 't', df: 0, statistic: 2.2, p: 0.03 },
      { test: 'F', df: 3, statistic: 3.4, p: 0.04 },
      { test: 'F', df: [2, 57], statistic: -1, p: 0.04 },
      { test: 'r', df: 48, statistic: 1.2, p: 0.04 },
      { test: 't', df: 28, statistic: 2.2, p: 0 },
      { test: 'chi2', df: 3, statistic: 8.2, p: 0.04, tails: 1 },
    ] as const;
    for (const input of bad) {
      const r = checkStats(input);
      expect(r.ok ? 'OK' : r.error.code, JSON.stringify(input)).toBe('INVALID_INPUT');
    }
  });
});

describe('grimCheck', () => {
  it('5.19 with n=28 at 2 decimals is impossible; 5.18 is possible', () => {
    expect(grimCheck(5.19, 28, 2)).toEqual({ ok: true, data: false });
    expect(grimCheck(5.18, 28, 2)).toEqual({ ok: true, data: true });
    expect(grimCheck(-5.18, 28, 2)).toEqual({ ok: true, data: true });
  });

  it('large samples cannot be checked this way and pass', () => {
    expect(grimCheck(5.19, 200, 2)).toEqual({ ok: true, data: true });
  });

  it('invalid n or decimals → INVALID_INPUT', () => {
    for (const [m, n, d] of [[5.1, 0, 2], [5.1, 2.5, 2], [5.1, 10, -1], [Number.NaN, 10, 2]] as const) {
      const r = grimCheck(m, n, d);
      expect(r.ok ? 'OK' : r.error.code).toBe('INVALID_INPUT');
    }
  });
});

describe('powerEstimate (two-sample, two-sided t-test, n per group, Cohen d)', () => {
  it('matches the exact noncentral-t power from scipy within 1e-4', () => {
    const exact: [number, number, number][] = [
      [10, 0.5, 0.1851],
      [20, 0.5, 0.33794],
      [64, 0.5, 0.80146],
      [26, 0.8, 0.80749],
      [100, 0.2, 0.29065],
      [50, 0.3, 0.3178],
      [15, 1.0, 0.75292],
    ];
    for (const [n, d, p] of exact) {
      const r = powerEstimate(n, d);
      if (!r.ok) throw new Error(r.error.message);
      expect(Math.abs(r.data - p), `n=${n} d=${d}`).toBeLessThan(1e-4);
    }
  });

  it('zero effect has power equal to alpha', () => {
    const r = powerEstimate(30, 0, 0.05);
    expect(r.ok && Math.abs(r.data - 0.05)).toBeLessThan(1e-6);
  });

  it('rejects n < 2, alpha outside (0,1), non-finite effect', () => {
    for (const [n, d, a] of [[1, 0.5, 0.05], [10, 0.5, 0], [10, 0.5, 1], [10, Number.POSITIVE_INFINITY, 0.05]] as const) {
      const r = powerEstimate(n, d, a);
      expect(r.ok ? 'OK' : r.error.code).toBe('INVALID_INPUT');
    }
  });
});
