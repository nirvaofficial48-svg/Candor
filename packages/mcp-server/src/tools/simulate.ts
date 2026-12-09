import { z } from 'zod';
import { fail, ok, type ToolResult } from '../core/errors.js';
import { PROVENANCE_KINDS, type ProvenanceKind } from '../core/provenance.js';
import { createRng, randomSeed, type Rng } from '../core/random.js';

/**
 * Monte Carlo simulation for `sim.montecarlo` (design §6.2): runway, growth and income paths, returning
 * percentiles, a probability of reaching a target, a sensitivity ranking, and every input's origin.
 */

export const DEFAULT_TRIALS = 10_000;
export const MAX_TRIALS = 200_000;
export const MIN_TRIALS = 100;
/** Runway is capped (months) when revenue covers costs, so results stay finite; the cap is always noted. */
export const RUNWAY_CAP_MONTHS = 600;

export type Distribution =
  | { kind: 'normal'; mean: number; sd: number }
  | { kind: 'lognormal'; mu: number; sigma: number }
  | { kind: 'triangular'; min: number; mode: number; max: number }
  | { kind: 'uniform'; min: number; max: number }
  | { kind: 'fixed'; value: number };

export interface SimInput {
  dist: Distribution;
  origin: ProvenanceKind;
  note?: string;
}

export type SimModel = 'runway' | 'growth' | 'income';

export interface SimRequest {
  model: SimModel;
  inputs: Record<string, SimInput>;
  /** Success threshold: runway months, final value, or savings. Enables probabilityOfSuccess. */
  target?: number;
  trials?: number;
  seed?: number;
}

export interface SimResult {
  percentiles: Record<'p5' | 'p25' | 'p50' | 'p75' | 'p95', number>;
  probabilityOfSuccess?: number;
  sensitivity: { input: string; spearman: number }[];
  assumptions: { input: string; origin: string }[];
  /** Plain-language notes the assistant must show: caps, clipped samples, model formula. */
  notes: string[];
  seed: number;
  trials: number;
}

interface ModelSpec {
  formula: string;
  /** input name → lowest allowed value */
  inputs: Record<string, number>;
  outcome(v: Record<string, number>): number;
}

const MODELS: Record<SimModel, ModelSpec> = {
  runway: {
    formula: `months of runway = cash / (monthlyCosts - monthlyRevenue), capped at ${RUNWAY_CAP_MONTHS}`,
    inputs: { cash: 0, monthlyCosts: 0, monthlyRevenue: 0 },
    outcome: (v) => {
      const burn = (v.monthlyCosts ?? 0) - (v.monthlyRevenue ?? 0);
      return burn <= 0 ? RUNWAY_CAP_MONTHS : Math.min((v.cash ?? 0) / burn, RUNWAY_CAP_MONTHS);
    },
  },
  growth: {
    formula: 'final value = start * (1 + monthlyGrowthRate) ^ months',
    inputs: { start: 0, monthlyGrowthRate: -1, months: 0 },
    outcome: (v) => (v.start ?? 0) * Math.pow(1 + (v.monthlyGrowthRate ?? 0), v.months ?? 0),
  },
  income: {
    formula: 'savings = (monthlyIncome - monthlyExpenses) * months',
    inputs: { monthlyIncome: 0, monthlyExpenses: 0, months: 0 },
    outcome: (v) => ((v.monthlyIncome ?? 0) - (v.monthlyExpenses ?? 0)) * (v.months ?? 0),
  },
};

const finite = z.number().refine(Number.isFinite, 'must be a finite number');
const DistributionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('normal'), mean: finite, sd: finite }),
  z.strictObject({ kind: z.literal('lognormal'), mu: finite, sigma: finite }),
  z.strictObject({ kind: z.literal('triangular'), min: finite, mode: finite, max: finite }),
  z.strictObject({ kind: z.literal('uniform'), min: finite, max: finite }),
  z.strictObject({ kind: z.literal('fixed'), value: finite }),
]);
const SimInputSchema = z.strictObject({
  dist: DistributionSchema,
  origin: z.enum(PROVENANCE_KINDS),
  note: z.string().optional(),
});
export const SimRequestSchema = z.strictObject({
  model: z.enum(['runway', 'growth', 'income']),
  inputs: z.record(z.string(), SimInputSchema),
  target: finite.optional(),
  trials: z.number().int().optional(),
  seed: z.number().int().min(0).max(0xffffffff).optional(),
});

/** Why a distribution is unusable for an input with lower bound `min`, or null if it is fine. */
function distProblem(name: string, d: Distribution, min: number): string | null {
  const zeroVar = (what: string) => `${name}: ${what} has zero variance; use {"kind":"fixed"} for a known value`;
  switch (d.kind) {
    case 'normal':
      if (d.sd < 0) return `${name}: sd must be positive`;
      if (d.sd === 0) return zeroVar('normal with sd 0');
      if (d.mean < min) return `${name}: mean ${d.mean} is below the lowest allowed value ${min}`;
      return null;
    case 'lognormal':
      if (d.sigma < 0) return `${name}: sigma must be positive`;
      if (d.sigma === 0) return zeroVar('lognormal with sigma 0');
      return null;
    case 'triangular':
      if (!(d.min <= d.mode && d.mode <= d.max)) return `${name}: triangular needs min <= mode <= max`;
      if (d.min === d.max) return zeroVar('triangular with min = max');
      if (d.min < min) return `${name}: min ${d.min} is below the lowest allowed value ${min}`;
      return null;
    case 'uniform':
      if (d.min > d.max) return `${name}: uniform needs min < max`;
      if (d.min === d.max) return zeroVar('uniform with min = max');
      if (d.min < min) return `${name}: min ${d.min} is below the lowest allowed value ${min}`;
      return null;
    case 'fixed':
      return d.value < min ? `${name}: value ${d.value} is below the lowest allowed value ${min}` : null;
  }
}

function standardNormal(rng: Rng): number {
  const u1 = 1 - rng.next(); // (0, 1]
  const u2 = rng.next();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function sampleDistribution(d: Distribution, rng: Rng): number {
  switch (d.kind) {
    case 'fixed':
      return d.value;
    case 'uniform':
      return d.min + (d.max - d.min) * rng.next();
    case 'normal':
      return d.mean + d.sd * standardNormal(rng);
    case 'lognormal':
      return Math.exp(d.mu + d.sigma * standardNormal(rng));
    case 'triangular': {
      const u = rng.next();
      const span = d.max - d.min;
      const cut = (d.mode - d.min) / span;
      return u < cut
        ? d.min + Math.sqrt(u * span * (d.mode - d.min))
        : d.max - Math.sqrt((1 - u) * span * (d.max - d.mode));
    }
  }
}

/** Percentile of sorted data with linear interpolation (numpy's default, "linear"). */
export function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) throw new Error('percentile of empty data');
  const pos = (q / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? 0;
  return a + (b - a) * (pos - lo);
}

function ranks(xs: readonly number[]): number[] {
  const order = xs.map((x, i) => [x, i] as const).sort((p, q) => p[0] - q[0]);
  const out = new Array<number>(xs.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]?.[0] === order[i]?.[0]) j++;
    const avg = (i + j) / 2 + 1; // average rank for ties
    for (let k = i; k <= j; k++) out[order[k]?.[1] ?? 0] = avg;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation (Pearson correlation of average ranks; matches scipy.stats.spearmanr). */
export function spearman(xs: readonly number[], ys: readonly number[]): number {
  const rx = ranks(xs);
  const ry = ranks(ys);
  const n = rx.length;
  const mx = rx.reduce((s, v) => s + v, 0) / n;
  const my = ry.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = (rx[i] ?? 0) - mx;
    const dy = (ry[i] ?? 0) - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxx === 0 || syy === 0 ? 0 : sxy / Math.sqrt(sxx * syy);
}

export function simMonteCarlo(req: SimRequest): ToolResult<SimResult> {
  const parsed = SimRequestSchema.safeParse(req);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return fail('INVALID_INPUT', `invalid request at ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'unknown'}`, false);
  }
  const r = parsed.data;
  const spec = MODELS[r.model];
  const trials = r.trials ?? DEFAULT_TRIALS;
  if (trials > MAX_TRIALS) return fail('INVALID_INPUT', `trials ${trials} exceeds the hard cap of 200,000`, false);
  if (trials < MIN_TRIALS) return fail('INVALID_INPUT', `trials must be at least ${MIN_TRIALS}`, false);

  const expected = Object.keys(spec.inputs);
  const given = Object.keys(r.inputs);
  const missing = expected.filter((k) => !given.includes(k));
  const unknown = given.filter((k) => !expected.includes(k));
  if (missing.length > 0 || unknown.length > 0) {
    return fail(
      'INVALID_INPUT',
      `model "${r.model}" needs exactly: ${expected.join(', ')}` +
        (missing.length ? `; missing: ${missing.join(', ')}` : '') +
        (unknown.length ? `; unknown: ${unknown.join(', ')}` : ''),
      false,
    );
  }
  interface Field {
    name: string;
    input: SimInput;
    lowest: number;
    samples: number[];
    clipped: number;
  }
  const fields: Field[] = [];
  for (const [name, lowest] of Object.entries(spec.inputs)) {
    const input = r.inputs[name];
    if (input === undefined) return fail('INVALID_INPUT', `missing input ${name}`, false);
    const problem = distProblem(name, input.dist, lowest);
    if (problem) return fail('INVALID_INPUT', problem, false);
    fields.push({ name, input, lowest, samples: new Array<number>(trials), clipped: 0 });
  }

  const seed = r.seed ?? randomSeed();
  const rng = createRng(seed);
  const outcomes = new Array<number>(trials);
  let capped = 0;
  for (let t = 0; t < trials; t++) {
    const v: Record<string, number> = {};
    for (const f of fields) {
      let x = sampleDistribution(f.input.dist, rng);
      if (x < f.lowest) {
        x = f.lowest;
        f.clipped++;
      }
      v[f.name] = x;
      f.samples[t] = x;
    }
    const out = spec.outcome(v);
    if (r.model === 'runway' && out >= RUNWAY_CAP_MONTHS) capped++;
    outcomes[t] = out;
  }

  const sorted = [...outcomes].sort((a, b) => a - b);
  const notes = [`model: ${spec.formula}`];
  for (const f of fields) {
    if (f.clipped > 0) notes.push(`${f.clipped} of ${trials} trials sampled ${f.name} below ${f.lowest} and were set to ${f.lowest}`);
  }
  if (capped > 0) {
    notes.push(`${capped} of ${trials} trials hit the ${RUNWAY_CAP_MONTHS}-month runway cap (revenue covered costs or burn was tiny)`);
  }

  const sensitivity = fields
    .filter((f) => f.input.dist.kind !== 'fixed')
    .map((f) => ({ input: f.name, spearman: spearman(f.samples, outcomes) }))
    .sort((a, b) => Math.abs(b.spearman) - Math.abs(a.spearman));

  const result: SimResult = {
    percentiles: {
      p5: percentile(sorted, 5),
      p25: percentile(sorted, 25),
      p50: percentile(sorted, 50),
      p75: percentile(sorted, 75),
      p95: percentile(sorted, 95),
    },
    sensitivity,
    assumptions: fields.map((f) => ({ input: f.name, origin: f.input.origin })),
    notes,
    seed,
    trials,
  };
  if (r.target !== undefined) {
    const target = r.target;
    result.probabilityOfSuccess = outcomes.filter((o) => o >= target).length / trials;
  }
  return ok(result);
}
