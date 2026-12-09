import { fail, ok, type ToolResult } from '../core/errors.js';

/**
 * Decision math for `calc.decision` (design §6.2). These return plain numbers. The tool layer (plan 03
 * Task 8) attaches `computed` provenance listing the inputs' origins (design decision, 2026-12-10).
 */

const SUM_TOLERANCE = 1e-9;

export function expectedValue(outcomes: { p: number; value: number }[]): ToolResult<number> {
  if (outcomes.length === 0) return fail('INVALID_INPUT', 'expectedValue needs at least one outcome', false);
  for (const [i, o] of outcomes.entries()) {
    if (!Number.isFinite(o.p) || o.p < 0 || o.p > 1) {
      return fail('INVALID_INPUT', `outcome ${i}: probability ${o.p} is outside [0, 1]`, false);
    }
    if (!Number.isFinite(o.value)) return fail('INVALID_INPUT', `outcome ${i}: value must be a finite number`, false);
  }
  const total = outcomes.reduce((s, o) => s + o.p, 0);
  if (Math.abs(total - 1) > SUM_TOLERANCE) {
    return fail('INVALID_INPUT', `probabilities sum to ${total}, not 1; list every outcome, including "nothing happens"`, false);
  }
  return ok(outcomes.reduce((s, o) => s + o.p * o.value, 0));
}

/** Units needed to cover fixed costs: fixed / unit margin (price minus variable cost per unit). */
export function breakEven(fixed: number, unitMargin: number): ToolResult<number> {
  if (!Number.isFinite(fixed) || fixed < 0) {
    return fail('INVALID_INPUT', 'fixed costs must be a finite number of at least 0', false);
  }
  if (!Number.isFinite(unitMargin)) return fail('INVALID_INPUT', 'unit margin must be a finite number', false);
  if (unitMargin === 0) {
    return fail('DIVISION_BY_ZERO', 'unit margin is 0: each sale only covers its own cost, so fixed costs are never covered', false);
  }
  if (unitMargin < 0) {
    return fail(
      'INVALID_INPUT',
      `unit margin is ${unitMargin}: the business loses money on every unit, so it never breaks even; selling more increases the loss`,
      false,
    );
  }
  return ok(fixed / unitMargin);
}

/** Posterior probability from a prior and a likelihood ratio P(evidence | H) / P(evidence | not H). */
export function bayesUpdate(prior: number, likelihoodRatio: number): ToolResult<number> {
  if (!Number.isFinite(prior) || prior < 0 || prior > 1) {
    return fail('INVALID_INPUT', `prior ${prior} is outside [0, 1]`, false);
  }
  if (!Number.isFinite(likelihoodRatio) || likelihoodRatio < 0) {
    return fail('INVALID_INPUT', 'likelihood ratio must be a finite number of at least 0', false);
  }
  if (prior === 1 && likelihoodRatio === 0) {
    return fail('INVALID_INPUT', 'a certain prior (1) contradicts evidence that is impossible under it (ratio 0)', false);
  }
  const numerator = prior * likelihoodRatio;
  return ok(numerator / (numerator + (1 - prior)));
}
