import { randomUUID } from 'node:crypto';
import { appendFile, chmod, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Clock } from '../connectors/base.js';
import { fail, ok, type ToolResult } from '../core/errors.js';
import { sourced, type Sourced } from '../core/provenance.js';

/**
 * Personal calibration log: the user records forecasts and later their outcomes. Stored only in a local file the
 * user owns (mode 0600). The tool is registered only on the local stdio server, so the data never leaves the machine.
 */
export interface CalibrationEntry {
  question: string;
  probability: number;
  /** YYYY-MM-DD */
  resolveBy: string;
}

type Line = ({ kind: 'log'; id: string; loggedAt: string } & CalibrationEntry) | { kind: 'resolve'; id: string; outcome: 0 | 1; resolvedAt: string };

export function defaultCalibrationFile(): string {
  const base = process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share');
  return join(base, 'candor', 'calibration.jsonl');
}

export function createCalibrationLog(o: { file: string; clock: Clock }) {
  const now = () => new Date(o.clock.now()).toISOString();

  async function readLines(): Promise<ToolResult<Line[]>> {
    let text: string;
    try {
      text = await readFile(o.file, 'utf8');
    } catch (e: unknown) {
      if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return ok([]);
      throw e;
    }
    const lines: Line[] = [];
    const rows = text.split('\n');
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]?.trim();
      if (!row) continue;
      try {
        lines.push(JSON.parse(row) as Line);
      } catch (e: unknown) {
        if (!(e instanceof SyntaxError)) throw e;
        return fail('INTERNAL', `the calibration file ${o.file} is damaged at line ${i + 1}; fix or move it`, false);
      }
    }
    return ok(lines);
  }

  async function append(line: Line): Promise<void> {
    await mkdir(dirname(o.file), { recursive: true, mode: 0o700 });
    await chmod(dirname(o.file), 0o700);
    await appendFile(o.file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    await chmod(o.file, 0o600);
  }

  return {
    async log(e: CalibrationEntry): Promise<ToolResult<{ id: string; resolveBy: string }>> {
      if (typeof e.question !== 'string' || !e.question.trim() || e.question.length > 500) {
        return fail('INVALID_INPUT', 'question must be 1-500 characters', false);
      }
      if (!(e.probability >= 0 && e.probability <= 1)) return fail('INVALID_INPUT', 'probability must be between 0 and 1', false);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(e.resolveBy) || Number.isNaN(Date.parse(e.resolveBy))) {
        return fail('INVALID_INPUT', 'resolveBy must be a date written YYYY-MM-DD', false);
      }
      const id = randomUUID();
      await append({ kind: 'log', id, loggedAt: now(), question: e.question, probability: e.probability, resolveBy: e.resolveBy });
      return ok({ id, resolveBy: e.resolveBy });
    },

    async resolve(id: string, outcome: number): Promise<ToolResult<Sourced<{ id: string; outcome: 0 | 1; brier: number }>>> {
      if (outcome !== 0 && outcome !== 1) return fail('INVALID_INPUT', 'outcome must be 0 (did not happen) or 1 (happened)', false);
      const lines = await readLines();
      if (!lines.ok) return lines;
      const entry = lines.data.find((l) => l.kind === 'log' && l.id === id);
      if (entry?.kind !== 'log') return fail('NOT_FOUND', 'no logged forecast has that id', false);
      if (lines.data.some((l) => l.kind === 'resolve' && l.id === id)) return fail('INVALID_INPUT', 'that forecast is already resolved', false);
      await append({ kind: 'resolve', id, outcome: outcome === 1 ? 1 : 0, resolvedAt: now() });
      const brier = (entry.probability - outcome) ** 2;
      return ok(sourced({ id, outcome: outcome === 1 ? (1 as const) : (0 as const), brier }, { kind: 'computed', source: 'Candor calibration: Brier score (probability − outcome)²', retrievedAt: now() }));
    },

    async summary(): Promise<ToolResult<Sourced<{ logged: number; resolved: number; meanBrier?: number }>>> {
      const lines = await readLines();
      if (!lines.ok) return lines;
      const logs = new Map<string, number>();
      const scores: number[] = [];
      for (const l of lines.data) if (l.kind === 'log') logs.set(l.id, l.probability);
      for (const l of lines.data) {
        const p = l.kind === 'resolve' ? logs.get(l.id) : undefined;
        if (l.kind === 'resolve' && p !== undefined) scores.push((p - l.outcome) ** 2);
      }
      const value = {
        logged: logs.size,
        resolved: scores.length,
        ...(scores.length ? { meanBrier: scores.reduce((a, b) => a + b, 0) / scores.length } : {}),
      };
      return ok(sourced(value, { kind: 'computed', source: 'Candor calibration: counts and mean Brier score from the local log', retrievedAt: now() }));
    },
  };
}
