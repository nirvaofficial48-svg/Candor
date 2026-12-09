import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';

export const MODES = ['personal', 'startup', 'research'] as const;
export type Mode = (typeof MODES)[number];

export interface Principle {
  id: string;
  text: string;
}

export interface ConstitutionSpec {
  version: string;
  core: Principle[];
  modes: Record<Mode, string[]>;
}

/** Thrown when the spec directory is not a valid constitution. `issues` lists every problem found. */
export class SpecError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`invalid constitution spec:\n- ${issues.join('\n- ')}`);
    this.name = 'SpecError';
    this.issues = issues;
  }
}

/** Conservative token estimate: ceil(chars / 3.5). Over-counts for English, which is the safe direction. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

const nonBlank = z.string().trim().min(1, { error: 'must not be empty or whitespace' });

const principleSchema = z.object({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, { error: 'id must be kebab-case' }),
  text: nonBlank,
});

const checklistSchema = z.array(nonBlank).min(1, { error: 'checklist must have at least one item' });

const specSchema = z.object({
  version: z.string({ error: 'version is required in core.md front-matter' }).regex(/^\d+\.\d+\.\d+$/, {
    error: 'version must be semver MAJOR.MINOR.PATCH',
  }),
  core: z
    .array(principleSchema)
    .length(10, { error: 'core must have exactly 10 principles' })
    .superRefine((principles, ctx) => {
      const seen = new Set<string>();
      for (const p of principles) {
        if (seen.has(p.id)) ctx.addIssue({ code: 'custom', message: `duplicate principle id "${p.id}"` });
        seen.add(p.id);
      }
    }),
  modes: z.object({ personal: checklistSchema, startup: checklistSchema, research: checklistSchema }),
});

const FRONT_MATTER = /^---\n([\s\S]*?)\n?---\n/;
const PRINCIPLE_LINE = /^(\d+)\.\s+\[([^\]]*)\]\s*(.*)$/;
const CHECKLIST_LINE = /^-\s+(.*)$/;

const HEADING_LINE = /^#{1,6}\s/;

/**
 * Every non-blank line must be a Markdown heading or match `item`; anything else is an issue,
 * so wrapped lines, fenced examples or other bullet styles can never be silently dropped.
 * `firstLine` is the 1-based file line number of `body`'s first line.
 */
function matchLines(body: string, item: RegExp, file: string, firstLine: number, issues: string[]): RegExpExecArray[] {
  const matches: RegExpExecArray[] = [];
  body.split('\n').forEach((line, i) => {
    if (line.trim() === '' || HEADING_LINE.test(line)) return;
    const m = item.exec(line);
    if (m) matches.push(m);
    else issues.push(`${file} line ${firstLine + i}: unrecognized line "${line}"`);
  });
  return matches;
}

function parseFrontMatter(src: string, issues: string[]): { fields: Record<string, string>; body: string } {
  const m = FRONT_MATTER.exec(src);
  if (!m) return { fields: {}, body: src };
  const fields: Record<string, string> = {};
  for (const line of (m[1] ?? '').split('\n')) {
    if (line.trim() === '') continue;
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!kv?.[1]) {
      issues.push(`core.md front-matter: cannot parse line "${line}"`);
      continue;
    }
    if (Object.hasOwn(fields, kv[1])) issues.push(`core.md front-matter: duplicate front-matter key "${kv[1]}"`);
    fields[kv[1]] = (kv[2] ?? '').trim();
  }
  return { fields, body: src.slice(m[0].length) };
}

function parseCore(src: string, issues: string[]): { version: string | undefined; core: Principle[] } {
  const { fields, body } = parseFrontMatter(src, issues);
  const firstLine = src.slice(0, src.length - body.length).split('\n').length;
  const core = matchLines(body, PRINCIPLE_LINE, 'core.md', firstLine, issues).map((m, i) => {
    const id = m[2] ?? '';
    const n = Number(m[1]);
    if (n !== i + 1) issues.push(`core.md: principle "${id}" is numbered ${n}, expected ${i + 1}`);
    return { id, text: m[3] ?? '' };
  });
  return { version: fields['version'], core };
}

function parseChecklist(src: string, file: string, issues: string[]): string[] {
  return matchLines(src, CHECKLIST_LINE, file, 1, issues).map((m) => m[1] ?? '');
}

function readRequired(path: string, issues: string[]): string | undefined {
  if (!existsSync(path)) {
    issues.push(`missing file ${path}`);
    return undefined;
  }
  // Normalise a Windows checkout (CRLF, BOM) so it parses exactly like LF.
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

/** Validate a ConstitutionSpec built by any means (not only parseSpec). Returns every issue; empty means valid. */
export function validateSpec(spec: ConstitutionSpec): string[] {
  const result = specSchema.safeParse(spec);
  if (result.success) return [];
  return result.error.issues.map((issue) => `${issue.path.length ? issue.path.join('.') : '(root)'}: ${issue.message}`);
}

/**
 * Parse and validate a constitution spec directory:
 *   core.md            front-matter `version`, then ten `N. [id] text` lines
 *   modes/<mode>.md    one `- item` line per checklist item, for every Mode
 * Throws SpecError listing every problem; never returns a partially valid spec.
 */
export function parseSpec(dir: string): ConstitutionSpec {
  const issues: string[] = [];

  const coreSrc = readRequired(join(dir, 'core.md'), issues);
  const { version, core } = coreSrc === undefined ? { version: undefined, core: [] } : parseCore(coreSrc, issues);

  const modes: Record<string, string[]> = {};
  for (const mode of MODES) {
    const src = readRequired(join(dir, 'modes', `${mode}.md`), issues);
    modes[mode] = src === undefined ? [] : parseChecklist(src, `modes/${mode}.md`, issues);
  }
  const modesDir = join(dir, 'modes');
  if (existsSync(modesDir)) {
    for (const file of readdirSync(modesDir)) {
      const name = basename(file, '.md');
      if (!(MODES as readonly string[]).includes(name)) issues.push(`unknown mode file modes/${file}`);
    }
  }

  const result = specSchema.safeParse({ version, core, modes });
  if (!result.success) {
    for (const issue of result.error.issues) {
      issues.push(`${issue.path.length ? issue.path.join('.') : '(root)'}: ${issue.message}`);
    }
  }
  if (issues.length > 0 || !result.success) throw new SpecError(issues);
  return result.data;
}
