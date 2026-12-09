import { z } from 'zod';

/**
 * Structured failure codes. A tool that cannot produce a sourced answer returns one of these:
 * it never substitutes a guessed value (plan 03 Global Constraints).
 */
export const TOOL_ERROR_CODES = [
  'INVALID_INPUT',
  'DIVISION_BY_ZERO',
  'NOT_FOUND',
  'EMPTY_SERIES',
  'UPSTREAM_ERROR',
  'RATE_LIMITED',
  'TIMEOUT',
  'TERMS_NOT_AUDITED',
  'NOT_CONFIGURED',
  'NO_BASE_RATE',
  'NOT_ALLOWED',
  'INTERNAL',
] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

export interface ToolError {
  code: ToolErrorCode;
  message: string;
  retryable: boolean;
}

export interface ToolFailure {
  ok: false;
  error: ToolError;
}
export type ToolResult<T> = { ok: true; data: T } | ToolFailure;

const ToolErrorSchema = z.strictObject({
  code: z.enum(TOOL_ERROR_CODES),
  message: z.string().min(1),
  retryable: z.boolean(),
});

/** Strict schema: a success has no `error`, a failure has no `data`. */
export function ToolResultSchema<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), data }),
    z.strictObject({ ok: z.literal(false), error: ToolErrorSchema }),
  ]);
}

export function ok<T>(data: T): ToolResult<T> {
  return { ok: true, data };
}

/** A failure; assignable to any ToolResult<T>. */
export function fail(code: ToolErrorCode, message: string, retryable: boolean): ToolFailure {
  if (message.trim() === '') throw new Error('a tool failure needs a message');
  return { ok: false, error: { code, message, retryable } };
}
