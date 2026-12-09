import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CompileError, PLATFORM_LIMITS, TARGETS, compile, type Target } from '../src/compile.js';
import { MODES, parseSpec, type Mode } from '../src/parse.js';

const SPEC_DIR = join(import.meta.dirname, '..', 'spec');
const GOLDEN_DIR = join(import.meta.dirname, 'golden');
// Goldens are written only by `pnpm golden:update` (sets this variable); a normal run never creates or changes them.
const UPDATE = process.env['CANDOR_UPDATE_GOLDENS'] === '1';
if (UPDATE && process.env['CI']) {
  throw new Error('refusing to update goldens in CI: goldens change only via a reviewed local `pnpm golden:update`');
}

const spec = parseSpec(SPEC_DIR);
const MODE_CASES: (Mode | undefined)[] = [undefined, ...MODES];
const CASES = TARGETS.flatMap((target) => MODE_CASES.map((mode) => [target, mode] as const));

function errorOf(fn: () => unknown): CompileError {
  try {
    fn();
  } catch (e) {
    if (e instanceof CompileError) return e;
    throw e;
  }
  throw new Error('expected CompileError');
}

describe('golden output for every target x mode', () => {
  it.each(CASES)('%s / %s', (target, mode) => {
    const golden = join(GOLDEN_DIR, `${target}.${mode ?? 'core'}.txt`);
    const { content } = compile(spec, target, mode);
    if (UPDATE) {
      mkdirSync(GOLDEN_DIR, { recursive: true });
      writeFileSync(golden, content);
      return;
    }
    expect(existsSync(golden), `missing golden ${golden}; run pnpm golden:update and review the diff`).toBe(true);
    expect(content).toBe(readFileSync(golden, 'utf8'));
  });
});

describe('compile', () => {
  it('all targets contain all ten principle ids', () => {
    for (const [target, mode] of CASES) {
      const { content } = compile(spec, target, mode);
      for (const p of spec.core) expect(content, `${target}/${mode ?? 'core'} lacks ${p.id}`).toContain(p.id);
    }
  });

  it('every target carries every principle text and exactly the requested mode checklist', () => {
    for (const [target, mode] of CASES) {
      const { content } = compile(spec, target, mode);
      const where = `${target}/${mode ?? 'core'}`;
      for (const p of spec.core) expect(content, `${where} lacks text of ${p.id}`).toContain(p.text);
      for (const m of MODES) {
        for (const item of spec.modes[m]) {
          if (m === mode) expect(content, `${where} lacks ${m} item`).toContain(item);
          else expect(content, `${where} leaks ${m} item`).not.toContain(item);
        }
      }
    }
  });

  it('golden directory holds exactly one file per target x mode', () => {
    const expected = CASES.map(([t, m]) => `${t}.${m ?? 'core'}.txt`).sort();
    expect(readdirSync(GOLDEN_DIR).sort()).toEqual(expected);
  });

  it('rejects a limit whose maxChars is not a positive integer', () => {
    for (const maxChars of [Number.NaN, 0, -5, 1.5]) {
      const limits = { ...PLATFORM_LIMITS, gem: { maxChars, verifiedOn: '2026-12-09' } };
      expect(errorOf(() => compile(spec, 'gem', undefined, limits)).message).toMatch(/gem: invalid platform limit/);
    }
  });

  it('rejects a limit whose verifiedOn is not an ISO date', () => {
    const limits = { ...PLATFORM_LIMITS, gem: { maxChars: 100_000, verifiedOn: 'yes' } };
    expect(errorOf(() => compile(spec, 'gem', undefined, limits)).message).toMatch(/gem: invalid platform limit/);
  });

  it('refuses to compile a spec that fails validation', () => {
    const bad = structuredClone(spec);
    bad.core[0] = { id: 'verdict-first', text: '   ' };
    expect(errorOf(() => compile(bad, 'claude-md')).message).toMatch(/invalid constitution spec/);
    expect(errorOf(() => compile({ ...spec, core: [] }, 'claude-md')).message).toMatch(/exactly 10/);
  });

  it('custom-instructions artifact throws when it exceeds maxChars', () => {
    const limits = { ...PLATFORM_LIMITS, 'custom-instructions': { maxChars: 100, verifiedOn: '2026-12-09' } };
    const err = errorOf(() => compile(spec, 'custom-instructions', undefined, limits));
    expect(err.message).toMatch(/custom-instructions/);
    expect(err.message).toMatch(/maxChars 100/);
  });

  it('claims a limit in limitsChecked only when it is verified and met', () => {
    const limits = { ...PLATFORM_LIMITS, 'custom-instructions': { maxChars: 100_000, verifiedOn: '2026-12-09' } };
    expect(compile(spec, 'custom-instructions', undefined, limits).limitsChecked).toEqual([
      'maxChars 100000 (verified 2026-12-09)',
    ]);
    for (const target of TARGETS) expect(compile(spec, target).limitsChecked).toEqual([]);
  });

  it('rejects a maxChars that has no verifiedOn date', () => {
    const limits = { ...PLATFORM_LIMITS, gem: { maxChars: 100_000 } };
    expect(errorOf(() => compile(spec, 'gem', undefined, limits)).message).toMatch(/gem.*not verified/);
  });

  it('compile is deterministic (same input, byte-identical output)', () => {
    const clone = structuredClone(spec);
    for (const [target, mode] of CASES) {
      expect(compile(clone, target, mode)).toEqual(compile(spec, target, mode));
    }
  });

  it('unknown target throws', () => {
    expect(errorOf(() => compile(spec, 'myspace' as Target)).message).toMatch(/unknown target "myspace"/);
  });

  it('unknown mode throws', () => {
    expect(errorOf(() => compile(spec, 'claude-md', 'poetry' as Mode)).message).toMatch(/unknown mode "poetry"/);
  });

  it('reports filename and token estimate', () => {
    const a = compile(spec, 'agents-md');
    expect(a).toMatchObject({ target: 'agents-md', filename: 'AGENTS.md' });
    expect(a.tokenEstimate).toBe(Math.ceil(a.content.length / 3.5));
  });
});
