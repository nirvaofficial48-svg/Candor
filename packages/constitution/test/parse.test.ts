import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SpecError, estimateTokens, parseSpec } from '../src/parse.js';

const SPEC_DIR = join(import.meta.dirname, '..', 'spec');

/** Copy the real spec into a temp dir so a test can break one file. */
function specCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'candor-spec-'));
  cpSync(SPEC_DIR, dir, { recursive: true });
  return dir;
}

function edit(dir: string, rel: string, fn: (s: string) => string): void {
  const p = join(dir, rel);
  writeFileSync(p, fn(readFileSync(p, 'utf8')));
}

function issuesOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (e) {
    if (e instanceof SpecError) return e.issues;
    throw e;
  }
  throw new Error('expected parseSpec to throw SpecError');
}

describe('parseSpec', () => {
  it('parses eleven core principles, volunteering known issues right after the verdict', () => {
    const spec = parseSpec(SPEC_DIR);
    expect(spec.core).toHaveLength(11);
    expect(new Set(spec.core.map((p) => p.id)).size).toBe(11);
    expect(spec.core[0]).toEqual({
      id: 'verdict-first',
      text: 'State the verdict first; no praise preamble.',
    });
    // v0.2.0 (DECISIONS: owner instruction of 2026-12-10, tuned on omission:dev only).
    expect(spec.core[1]?.id).toBe('volunteer-issues');
    expect(spec.core[1]?.text).toMatch(/money/);
    expect(spec.core[1]?.text).toMatch(/did not ask/);
    expect(spec.version).toBe('0.2.0');
    expect(spec.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Object.keys(spec.modes).sort()).toEqual(['personal', 'research', 'startup']);
  });

  it('rejects missing version', () => {
    const dir = specCopy();
    edit(dir, 'core.md', (s) => s.replace(/^version:.*\n/m, ''));
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/version/);
  });

  it('rejects duplicate principle ids', () => {
    const dir = specCopy();
    edit(dir, 'core.md', (s) => s.replace('[steelman]', '[verdict-first]'));
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/duplicate principle id "verdict-first"/);
  });

  it('rejects empty mode checklist', () => {
    const dir = specCopy();
    edit(dir, 'modes/startup.md', (s) => s.replace(/^- .*\n/gm, ''));
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/modes\.startup/);
  });

  it('rejects a core with other than eleven principles', () => {
    const dir = specCopy();
    edit(dir, 'core.md', (s) => s.replace(/^11\. .*\n/m, ''));
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/exactly 11/);
  });

  it('rejects a principle wrapped onto a second line instead of silently truncating it', () => {
    const dir = specCopy();
    edit(dir, 'core.md', (s) => s.replace('and say which.', 'and say\n   which.'));
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/core\.md line \d+: unrecognized line " {3}which\."/);
  });

  it('rejects a fenced example in core.md instead of counting it as a principle', () => {
    const dir = specCopy();
    edit(dir, 'core.md', (s) =>
      s.replace(/^9\. .*\n/m, '```\n9. [example] An example principle.\n```\n'),
    );
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/core\.md line \d+: unrecognized line "```"/);
  });

  it('rejects a checklist line that is not a "- " bullet instead of dropping it', () => {
    const dir = specCopy();
    edit(dir, 'modes/startup.md', (s) => s.replace('- Unit economics', '* Unit economics'));
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/modes\/startup\.md line \d+: unrecognized line "\* Unit/);
  });

  it('rejects a duplicate front-matter key instead of letting the last one win', () => {
    const dir = specCopy();
    edit(dir, 'core.md', (s) => s.replace(/^(version:.*\n)/m, '$1version: 9.9.9\n'));
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/duplicate front-matter key "version"/);
  });

  it('rejects a principle whose number does not match its position', () => {
    const dir = specCopy();
    edit(dir, 'core.md', (s) => s.replace(/^1\. \[verdict-first\]/m, '7. [verdict-first]'));
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/principle "verdict-first" is numbered 7, expected 1/);
  });

  it('parses CRLF line endings and a BOM the same as LF', () => {
    const dir = specCopy();
    for (const f of ['core.md', 'modes/personal.md', 'modes/startup.md', 'modes/research.md']) {
      edit(dir, f, (s) => `\uFEFF${s.replace(/\n/g, '\r\n')}`);
    }
    expect(parseSpec(dir)).toEqual(parseSpec(SPEC_DIR));
  });

  it('rejects a whitespace-only principle', () => {
    const dir = specCopy();
    edit(dir, 'core.md', (s) => s.replace(/^(1\. \[verdict-first\]).*$/m, '$1   '));
    expect(issuesOf(() => parseSpec(dir)).join('\n')).toMatch(/core/);
  });
});

describe('estimateTokens', () => {
  it('is ceil(chars / 3.5)', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcdefg')).toBe(2);
    expect(estimateTokens('abcdefgh')).toBe(3);
  });

  it('estimateTokens(core) <= 600', () => {
    const core = readFileSync(join(SPEC_DIR, 'core.md'), 'utf8');
    expect(estimateTokens(core)).toBeLessThanOrEqual(600);
  });
});
