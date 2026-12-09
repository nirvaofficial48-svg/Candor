import { z } from 'zod';
import { MODES, estimateTokens, validateSpec, type ConstitutionSpec, type Mode } from './parse.js';
import type { TargetRenderer } from './render.js';
import { agentsMd } from './targets/agentsMd.js';
import { claudeMd } from './targets/claudeMd.js';
import { customGpt } from './targets/customGpt.js';
import { customInstructions } from './targets/customInstructions.js';
import { geminiMd } from './targets/geminiMd.js';
import { gem } from './targets/gem.js';

export const TARGETS = ['claude-md', 'agents-md', 'gemini-md', 'custom-instructions', 'gem', 'custom-gpt'] as const;
export type Target = (typeof TARGETS)[number];

export interface CompiledArtifact {
  target: Target;
  filename: string;
  content: string;
  tokenEstimate: number;
  /** Platform limits this artifact was checked against. Only limits with a verifiedOn date are ever listed. */
  limitsChecked: string[];
}

export interface PlatformLimit {
  maxChars?: number;
  /** ISO date the limit was confirmed from the platform's live UI or official docs (record source in DECISIONS.md V7). */
  verifiedOn?: string;
}

/**
 * Per-platform field limits. Every value stays undefined until verified from the platform itself
 * (DECISIONS.md V7). An unverified number is never enforced or claimed.
 */
export const PLATFORM_LIMITS: Readonly<Record<Target, Readonly<PlatformLimit>>> = Object.freeze({
  'claude-md': { maxChars: undefined, verifiedOn: undefined },
  'agents-md': { maxChars: undefined, verifiedOn: undefined },
  'gemini-md': { maxChars: undefined, verifiedOn: undefined },
  'custom-instructions': { maxChars: undefined, verifiedOn: undefined },
  gem: { maxChars: undefined, verifiedOn: undefined },
  'custom-gpt': { maxChars: undefined, verifiedOn: undefined },
});

export class CompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompileError';
  }
}

const limitSchema = z.object({
  maxChars: z.number().int().positive().optional(),
  verifiedOn: z.iso.date().optional(),
});

const RENDERERS: Record<Target, TargetRenderer> = {
  'claude-md': claudeMd,
  'agents-md': agentsMd,
  'gemini-md': geminiMd,
  'custom-instructions': customInstructions,
  gem,
  'custom-gpt': customGpt,
};

function isTarget(value: string): value is Target {
  return (TARGETS as readonly string[]).includes(value);
}

function isMode(value: string): value is Mode {
  return (MODES as readonly string[]).includes(value);
}

/**
 * Compile the constitution (core, plus one mode's checklist if given) for one platform.
 * Pure and deterministic. Throws CompileError on an unknown target/mode, an unverified limit,
 * or output exceeding a verified limit. `limits` defaults to PLATFORM_LIMITS.
 */
export function compile(
  spec: ConstitutionSpec,
  target: Target,
  mode?: Mode,
  limits: Readonly<Record<Target, Readonly<PlatformLimit>>> = PLATFORM_LIMITS,
): CompiledArtifact {
  if (!isTarget(target)) {
    throw new CompileError(`unknown target "${String(target)}"; expected one of: ${TARGETS.join(', ')}`);
  }
  if (mode !== undefined && !isMode(mode)) {
    throw new CompileError(`unknown mode "${String(mode)}"; expected one of: ${MODES.join(', ')}`);
  }

  const specIssues = validateSpec(spec);
  if (specIssues.length > 0) {
    throw new CompileError(`invalid constitution spec:\n- ${specIssues.join('\n- ')}`);
  }

  const parsedLimit = limitSchema.safeParse(limits[target]);
  if (!parsedLimit.success) {
    const why = parsedLimit.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new CompileError(`${target}: invalid platform limit (${why})`);
  }
  const limit = parsedLimit.data;

  const renderer = RENDERERS[target];
  const content = renderer.render({
    version: spec.version,
    core: spec.core,
    mode,
    checklist: mode === undefined ? [] : spec.modes[mode],
  });

  const limitsChecked: string[] = [];
  if (limit.maxChars !== undefined) {
    if (!limit.verifiedOn) {
      throw new CompileError(
        `${target}: maxChars ${limit.maxChars} is not verified (no verifiedOn date); limits must be verified from the platform, not assumed`,
      );
    }
    if (content.length > limit.maxChars) {
      throw new CompileError(
        `${target}${mode ? ` (${mode} mode)` : ''}: ${content.length} chars exceeds platform limit maxChars ${limit.maxChars} (verified ${limit.verifiedOn})`,
      );
    }
    limitsChecked.push(`maxChars ${limit.maxChars} (verified ${limit.verifiedOn})`);
  }

  return { target, filename: renderer.filename, content, tokenEstimate: estimateTokens(content), limitsChecked };
}
