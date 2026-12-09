import { z } from 'zod';
import { ToolResultSchema } from './core/errors.js';
import { SourcedSchema } from './core/provenance.js';
import { UntrustedSchema } from './core/untrusted.js';
import { VERIFY_COMMANDS } from './tools/codeVerify.js';

/** Strict output schemas, one per tool. A tool output that fails its schema is turned into an INTERNAL error. */
const str = z.string();
const strs = z.array(z.string());
const prob = z.number().min(0).max(1);

const Sim = z.strictObject({
  percentiles: z.strictObject({ p5: z.number(), p25: z.number(), p50: z.number(), p75: z.number(), p95: z.number() }),
  probabilityOfSuccess: prob.optional(),
  sensitivity: z.array(z.strictObject({ input: str, spearman: z.number().min(-1).max(1) })),
  assumptions: z.array(z.strictObject({ input: str, origin: str })),
  notes: strs,
  seed: z.number().int(),
  trials: z.number().int().positive(),
});

const Forecast = z.strictObject({
  forecasts: z.array(
    SourcedSchema(
      z.strictObject({
        institution: str,
        publishedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        horizon: z.string().regex(/^\d{4}$/),
        value: z.number(),
        unit: str,
        measure: UntrustedSchema.optional(),
        outdated: z.boolean(),
      }),
    ),
  ),
  disagreement: SourcedSchema(z.strictObject({ min: z.number(), max: z.number(), note: str })).optional(),
  unavailable: z.array(z.strictObject({ institution: str, reason: str })),
  notes: strs,
});

const BaseRate = z.strictObject({
  rate: prob,
  sampleSize: z.number().int().positive().optional(),
  period: str,
  caveats: z.array(str).min(1),
  matched: str,
});

const Evidence = z.strictObject({
  items: z.array(
    SourcedSchema(
      z.strictObject({
        title: UntrustedSchema,
        summary: UntrustedSchema.optional(),
        year: z.number().int().optional(),
        doi: str.optional(),
        type: str.optional(),
        retracted: z.boolean(),
      }),
    ),
  ),
  notes: strs,
});

const Citation = z.strictObject({
  status: z.enum(['verified', 'not_found', 'mismatch', 'retracted', 'preprint_published']),
  matched: SourcedSchema(z.strictObject({ title: UntrustedSchema, year: z.number().int().optional(), doi: str })).optional(),
  abstract: UntrustedSchema.optional(),
  notes: strs,
});

const CodeVerify = z.strictObject({
  results: z.array(
    z.strictObject({
      command: z.enum(VERIFY_COMMANDS),
      exitCode: z.number().int(),
      durationMs: z.number().int().min(0),
      timedOut: z.boolean(),
      outputTail: UntrustedSchema,
      truncated: z.boolean(),
    }),
  ),
  skipped: z.array(z.strictObject({ command: z.enum(VERIFY_COMMANDS), reason: str })),
  networkIsolated: z.boolean(),
  notes: strs,
});

/** The `data` of a successful result, per tool. */
export const DATA_SCHEMAS = {
  simulate: SourcedSchema(Sim),
  expected_value: SourcedSchema(z.number()),
  break_even: SourcedSchema(z.number().min(0)),
  bayes_update: SourcedSchema(prob),
  check_stats: SourcedSchema(z.strictObject({ consistent: z.boolean(), recomputedP: prob, decisionError: z.boolean() })),
  grim_check: SourcedSchema(z.boolean()),
  power_estimate: SourcedSchema(prob),
  forecast_lookup: Forecast,
  base_rate_get: SourcedSchema(BaseRate),
  evidence_search: Evidence,
  verify_citation: Citation,
  code_verify: SourcedSchema(CodeVerify),
  calibration_log: z.strictObject({ id: z.uuid(), resolveBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  calibration_resolve: SourcedSchema(z.strictObject({ id: str, outcome: z.union([z.literal(0), z.literal(1)]), brier: prob })),
  calibration_summary: SourcedSchema(z.strictObject({ logged: z.number().int().min(0), resolved: z.number().int().min(0), meanBrier: prob.optional() })),
} satisfies Record<string, z.ZodType>;

export type ToolName = keyof typeof DATA_SCHEMAS;
export const TOOL_NAMES = Object.keys(DATA_SCHEMAS) as ToolName[];

/** Full result schema (success or structured failure), per tool. */
export const OUTPUT_SCHEMAS: Readonly<Record<string, z.ZodType>> = Object.fromEntries(
  TOOL_NAMES.map((n) => [n, ToolResultSchema(DATA_SCHEMAS[n])]),
);
