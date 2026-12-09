import chisqCdf from '@stdlib/stats-base-dists-chisquare-cdf';
import chisqPdf from '@stdlib/stats-base-dists-chisquare-pdf';
import chisqQuantile from '@stdlib/stats-base-dists-chisquare-quantile';
import fCdf from '@stdlib/stats-base-dists-f-cdf';
import normalCdf from '@stdlib/stats-base-dists-normal-cdf';
import tCdf from '@stdlib/stats-base-dists-t-cdf';
import tQuantile from '@stdlib/stats-base-dists-t-quantile';
import { fail, ok, type ToolResult } from '../core/errors.js';

export interface StatsReport {
  test: 't' | 'F' | 'chi2' | 'r' | 'z';
  /** t, chi2, r: degrees of freedom. F: [numerator, denominator]. z: ignored. */
  df: number | readonly [number, number];
  statistic: number;
  p: number;
  tails?: 1 | 2;
  /** How the p-value was reported: "p = .03" (default), "p < .05" or "p > .05". */
  pComparison?: '=' | '<' | '>';
  /** Decimals as printed in the paper. Default: inferred from the number (trailing zeros are lost, so this is lenient). */
  statisticDecimals?: number;
  pDecimals?: number;
}

export interface StatsCheck {
  consistent: boolean;
  recomputedP: number;
  /** Inconsistent AND the significance verdict at .05 flips (statcheck's "gross inconsistency"). */
  decisionError: boolean;
}

const ALPHA = 0.05;

function inferDecimals(x: number): number {
  const s = Math.abs(x).toString();
  const exp = /e-(\d+)$/.exec(s);
  if (exp) return Number(exp[1]) + (s.split('e')[0]?.split('.')[1]?.length ?? 0);
  return s.split('.')[1]?.length ?? 0;
}

type PFn = (stat: number) => number;

function pFunction(r: StatsReport): PFn | string {
  const tails = r.tails ?? 2;
  const one = (df: number) => (x: number) => 1 - tCdf(Math.abs(x), df);
  switch (r.test) {
    case 't':
    case 'r': {
      if (typeof r.df !== 'number' || !(r.df > 0) || !Number.isFinite(r.df)) return `${r.test} needs a positive df`;
      const df = r.df;
      const toT = r.test === 'r' ? (x: number) => (x * Math.sqrt(df)) / Math.sqrt(1 - x * x) : (x: number) => x;
      return (x) => tails * one(df)(toT(x));
    }
    case 'z':
      return (x) => tails * (1 - normalCdf(Math.abs(x), 0, 1));
    case 'F': {
      if (r.tails === 1) return 'F tests are one-sided by construction; leave tails out';
      if (typeof r.df === 'number') return 'F needs df as [numerator, denominator]';
      const [d1, d2] = r.df;
      if (!(d1 > 0) || !(d2 > 0) || !Number.isFinite(d1) || !Number.isFinite(d2)) return 'F degrees of freedom must be positive';
      return (x) => 1 - fCdf(x, d1, d2);
    }
    case 'chi2': {
      if (r.tails === 1) return 'chi-square tests are one-sided by construction; leave tails out';
      if (typeof r.df !== 'number' || !(r.df > 0) || !Number.isFinite(r.df)) return 'chi2 needs a positive df';
      const df = r.df;
      return (x) => 1 - chisqCdf(x, df);
    }
  }
}

/** Recompute a reported p-value from its test statistic and check the two agree (statcheck-style). */
export function checkStats(r: StatsReport): ToolResult<StatsCheck> {
  const cmp = r.pComparison ?? '=';
  if (!Number.isFinite(r.statistic)) return fail('INVALID_INPUT', 'statistic must be a finite number', false);
  if (!(r.p > 0) || !(r.p <= 1)) {
    return fail('INVALID_INPUT', 'p must be in (0, 1]; a p-value printed as .000 should be entered as p < .001', false);
  }
  if ((r.test === 'F' || r.test === 'chi2') && r.statistic < 0) return fail('INVALID_INPUT', `${r.test} statistic cannot be negative`, false);
  if (r.test === 'r' && !(Math.abs(r.statistic) < 1)) return fail('INVALID_INPUT', 'a correlation must be strictly between -1 and 1', false);
  for (const d of [r.statisticDecimals, r.pDecimals]) {
    if (d !== undefined && (!Number.isInteger(d) || d < 0 || d > 10)) return fail('INVALID_INPUT', 'decimals must be an integer from 0 to 10', false);
  }
  const pf = pFunction(r);
  if (typeof pf === 'string') return fail('INVALID_INPUT', pf, false);

  const x = Math.abs(r.statistic);
  const hs = 0.5 * 10 ** -(r.statisticDecimals ?? inferDecimals(r.statistic));
  const lo = Math.max(0, x - hs);
  const hi = r.test === 'r' ? Math.min(x + hs, 1 - 1e-12) : x + hs;
  const recomputedP = pf(x);
  const pHigh = pf(lo);
  const pLow = pf(hi);
  const hp = 0.5 * 10 ** -(r.pDecimals ?? inferDecimals(r.p));
  const consistent = cmp === '=' ? pLow <= r.p + hp && pHigh >= r.p - hp : cmp === '<' ? pLow < r.p : pHigh > r.p;
  const reportedSig = cmp === '>' ? false : r.p <= ALPHA;
  const recomputedSig = recomputedP < ALPHA;
  return ok({ consistent, recomputedP, decisionError: !consistent && reportedSig !== recomputedSig });
}

/** GRIM test: can a mean of integer data with n items, printed to `decimals` places, be this value? */
export function grimCheck(mean: number, n: number, decimals: number): ToolResult<boolean> {
  if (!Number.isFinite(mean)) return fail('INVALID_INPUT', 'mean must be a finite number', false);
  if (!Number.isInteger(n) || n < 1 || n > 1e9) return fail('INVALID_INPUT', 'n must be a positive whole number', false);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 10) return fail('INVALID_INPUT', 'decimals must be an integer from 0 to 10', false);
  if (n >= 10 ** decimals) return ok(true); // every printed mean is reachable; GRIM cannot tell
  const tol = 0.5 * 10 ** -decimals + 1e-12;
  const centre = mean * n;
  for (let s = Math.floor(centre) - 1; s <= Math.ceil(centre) + 1; s++) {
    if (Math.abs(s / n - mean) <= tol) return ok(true);
  }
  return ok(false);
}

/**
 * Power of a two-sided two-sample t-test with n per group and standardised effect d (Cohen's d).
 * Exact noncentral-t power, written as an integral over the chi-square distribution of the variance estimate
 * using library distributions (no hand-written CDFs): power = E_V[ 1 − Φ(c·s − δ) + Φ(−c·s − δ) ], s = √(V/ν).
 */
export function powerEstimate(n: number, effectSize: number, alpha = ALPHA): ToolResult<number> {
  if (!Number.isInteger(n) || n < 2 || n > 1e7) return fail('INVALID_INPUT', 'n (per group) must be a whole number of at least 2', false);
  if (!Number.isFinite(effectSize)) return fail('INVALID_INPUT', 'effect size must be a finite number', false);
  if (!(alpha > 0 && alpha < 1)) return fail('INVALID_INPUT', 'alpha must be between 0 and 1', false);
  const nu = 2 * n - 2;
  const delta = Math.abs(effectSize) * Math.sqrt(n / 2);
  const c = tQuantile(1 - alpha / 2, nu);
  const a = chisqQuantile(1e-12, nu);
  const b = chisqQuantile(1 - 1e-12, nu);
  const steps = 4000;
  const h = (b - a) / steps;
  const f = (v: number) => {
    const s = Math.sqrt(v / nu);
    return (1 - normalCdf(c * s - delta, 0, 1) + normalCdf(-c * s - delta, 0, 1)) * chisqPdf(v, nu);
  };
  let sum = f(a) + f(b);
  for (let i = 1; i < steps; i++) sum += (i % 2 === 1 ? 4 : 2) * f(a + i * h);
  const power = (sum * h) / 3;
  return ok(Math.min(1, Math.max(0, power)));
}
