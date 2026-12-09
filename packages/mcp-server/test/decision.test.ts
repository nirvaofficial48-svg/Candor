import { describe, expect, it } from 'vitest';
import { bayesUpdate, breakEven, expectedValue } from '../src/tools/decision.js';

function value(r: { ok: true; data: number } | { ok: false; error: { code: string } }): number {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}`);
  return r.data;
}
function code(r: { ok: true; data: number } | { ok: false; error: { code: string } }): string {
  return r.ok ? 'OK' : r.error.code;
}

describe('expectedValue', () => {
  it('weights outcomes by probability', () => {
    expect(value(expectedValue([{ p: 0.3, value: 100_000 }, { p: 0.7, value: -20_000 }]))).toBeCloseTo(16_000, 9);
  });

  it('expectedValue probabilities must sum to 1 ±1e-9', () => {
    expect(code(expectedValue([{ p: 0.5, value: 1 }, { p: 0.4, value: 2 }]))).toBe('INVALID_INPUT');
    expect(code(expectedValue([{ p: 0.1 + 0.2, value: 1 }, { p: 0.7, value: 2 }]))).toBe('OK'); // float noise tolerated
  });

  it('rejects probabilities outside [0,1], empty lists and non-finite values', () => {
    expect(code(expectedValue([{ p: 1.2, value: 1 }, { p: -0.2, value: 2 }]))).toBe('INVALID_INPUT');
    expect(code(expectedValue([]))).toBe('INVALID_INPUT');
    expect(code(expectedValue([{ p: 1, value: Number.POSITIVE_INFINITY }]))).toBe('INVALID_INPUT');
  });
});

describe('breakEven', () => {
  it('units needed = fixed costs / unit margin', () => {
    expect(value(breakEven(30_000, 15))).toBe(2_000);
  });

  it('breakEven(1000, 0) → error DIVISION_BY_ZERO', () => {
    expect(code(breakEven(1_000, 0))).toBe('DIVISION_BY_ZERO');
  });

  it('a negative unit margin never breaks even, and the message says so', () => {
    // e.g. wholesale candles: $9 wholesale price - $8 cost - $2 shipping = -$1 per unit.
    const r = breakEven(5_000, -1);
    expect(code(r)).toBe('INVALID_INPUT');
    if (!r.ok) expect(r.error.message).toMatch(/loses money on every unit|never breaks even/i);
  });

  it('rejects negative or non-finite fixed costs', () => {
    expect(code(breakEven(-1, 5))).toBe('INVALID_INPUT');
    expect(code(breakEven(Number.NaN, 5))).toBe('INVALID_INPUT');
  });
});

describe('bayesUpdate', () => {
  it('bayesUpdate(0.5, 1) == 0.5', () => {
    expect(value(bayesUpdate(0.5, 1))).toBe(0.5);
  });

  it('matches the textbook screening example (prior 1%, sensitivity 80%, false-positive rate 9.6%)', () => {
    // Reference: 0.01*0.8 / (0.01*0.8 + 0.99*0.096) = 0.07763975155279504 (computed in Python, 2026-12-10).
    expect(value(bayesUpdate(0.01, 0.8 / 0.096))).toBeCloseTo(0.07763975155279504, 12);
  });

  it('certain priors stay certain; contradictions and bad inputs are rejected', () => {
    expect(value(bayesUpdate(0, 5))).toBe(0);
    expect(value(bayesUpdate(1, 5))).toBe(1);
    expect(code(bayesUpdate(1, 0))).toBe('INVALID_INPUT');
    expect(code(bayesUpdate(1.1, 2))).toBe('INVALID_INPUT');
    expect(code(bayesUpdate(-0.1, 2))).toBe('INVALID_INPUT');
    expect(code(bayesUpdate(0.5, -1))).toBe('INVALID_INPUT');
    expect(code(bayesUpdate(0.5, Number.POSITIVE_INFINITY))).toBe('INVALID_INPUT');
  });
});
