import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createCalibrationLog } from '../src/tools/calibration.js';
import { clockAt } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'candor-calibration-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
const NOW = clockAt(Date.parse('2026-12-10T03:00:00Z'));

describe('calibration log (local file, user-owned)', () => {
  it('logs a forecast, resolves it, and scores it (Brier) with computed provenance', async () => {
    const file = join(dir, 'a', 'calibration.jsonl');
    const cal = createCalibrationLog({ file, clock: NOW });
    const logged = await cal.log({ question: 'Will the pilot sign 3 paying customers by March?', probability: 0.7, resolveBy: '2027-03-31' });
    if (!logged.ok) throw new Error(logged.error.message);
    const r = await cal.resolve(logged.data.id, 1);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.value.brier).toBeCloseTo(0.09, 12);
    expect(r.data.provenance[0]?.kind).toBe('computed');
    const s = await cal.summary();
    expect(s.ok && s.data.value).toMatchObject({ logged: 1, resolved: 1, meanBrier: expect.closeTo(0.09, 12) as number });
  });

  it('stores only on disk at the configured path, readable by the owner only', async () => {
    const file = join(dir, 'b', 'calibration.jsonl');
    const cal = createCalibrationLog({ file, clock: NOW });
    await cal.log({ question: 'Q', probability: 0.5, resolveBy: '2027-01-01' });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, 'b')).mode & 0o777).toBe(0o700);
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('survives a restart: a new instance reads the same file', async () => {
    const file = join(dir, 'c', 'calibration.jsonl');
    const first = await createCalibrationLog({ file, clock: NOW }).log({ question: 'Q', probability: 0.2, resolveBy: '2027-01-01' });
    if (!first.ok) throw new Error(first.error.message);
    const r = await createCalibrationLog({ file, clock: NOW }).resolve(first.data.id, 0);
    expect(r.ok && r.data.value.brier).toBeCloseTo(0.04, 12);
  });

  it('rejects bad input, unknown ids and double resolution', async () => {
    const cal = createCalibrationLog({ file: join(dir, 'd', 'calibration.jsonl'), clock: NOW });
    for (const e of [
      { question: '', probability: 0.5, resolveBy: '2027-01-01' },
      { question: 'Q', probability: 1.2, resolveBy: '2027-01-01' },
      { question: 'Q', probability: 0.5, resolveBy: 'next March' },
      { question: 'x'.repeat(501), probability: 0.5, resolveBy: '2027-01-01' },
    ]) {
      const r = await cal.log(e);
      expect(r.ok ? 'OK' : r.error.code, JSON.stringify(e).slice(0, 60)).toBe('INVALID_INPUT');
    }
    expect((await cal.resolve('no-such-id', 1)).ok).toBe(false);
    const logged = await cal.log({ question: 'Q', probability: 0.5, resolveBy: '2027-01-01' });
    if (!logged.ok) throw new Error(logged.error.message);
    expect((await cal.resolve(logged.data.id, 1)).ok).toBe(true);
    const again = await cal.resolve(logged.data.id, 0);
    expect(again.ok ? 'OK' : again.error.code).toBe('INVALID_INPUT');
  });

  it('a corrupted line is reported, not silently dropped', async () => {
    const file = join(dir, 'e', 'calibration.jsonl');
    const cal = createCalibrationLog({ file, clock: NOW });
    await cal.log({ question: 'Q', probability: 0.5, resolveBy: '2027-01-01' });
    writeFileSync(file, `${readFileSync(file, 'utf8')}{broken\n`, { mode: 0o600 });
    const s = await cal.summary();
    expect(s.ok ? 'OK' : s.error.code).toBe('INTERNAL');
    if (!s.ok) expect(s.error.message).toMatch(/line 2/);
  });
});
