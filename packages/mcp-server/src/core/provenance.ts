import { z } from 'zod';

/**
 * Where a number came from. Every number a Candor tool returns carries at least one of these
 * (design §6.2; plan 03 Global Constraints).
 * - sourced: fetched from a named external source; must link to it.
 * - user: given by the user in the tool call.
 * - assumption: an assumed value the assistant must show as such.
 * - computed: derived by a Candor tool from other labelled inputs.
 */
export const PROVENANCE_KINDS = ['sourced', 'user', 'assumption', 'computed'] as const;
export type ProvenanceKind = (typeof PROVENANCE_KINDS)[number];

export const ProvenanceSchema = z
  .strictObject({
    kind: z.enum(PROVENANCE_KINDS),
    source: z.string().trim().min(1),
    url: z.url({ protocol: /^https?$/ }).optional(),
    retrievedAt: z.iso.datetime({ offset: true }),
    asOf: z.string().trim().min(1).optional(),
  })
  .refine((p) => p.kind !== 'sourced' || p.url !== undefined, {
    error: 'provenance of kind "sourced" must include the source url',
    path: ['url'],
  });

export interface Provenance {
  kind: ProvenanceKind;
  source: string;
  url?: string;
  retrievedAt: string;
  asOf?: string;
}

export interface Sourced<T> {
  value: T;
  provenance: Provenance[];
}

/** Schema for a value with at least one valid provenance entry. */
export function SourcedSchema<T extends z.ZodType>(value: T) {
  return z.strictObject({ value, provenance: z.array(ProvenanceSchema).min(1) });
}

export class ProvenanceError extends Error {
  override readonly name = 'ProvenanceError';
}

/** Attach provenance to a value. Throws ProvenanceError on invalid provenance (a programming error). */
export function sourced<T>(value: T, p: Provenance): Sourced<T> {
  const parsed = ProvenanceSchema.safeParse(p);
  if (!parsed.success) {
    throw new ProvenanceError(`invalid provenance: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  return { value, provenance: [p] };
}
