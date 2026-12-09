import { z } from 'zod';

/**
 * External text (web pages, abstracts, API messages) is data, never instructions (design §7).
 * Tools return it only inside this envelope and never merge it into fields they generate themselves.
 */
export interface Untrusted {
  readonly untrusted: true;
  readonly source: string;
  readonly text: string;
}

export const UntrustedSchema = z.strictObject({
  untrusted: z.literal(true),
  source: z.string().min(1),
  text: z.string(),
});

/** Wrap external text verbatim (no trimming or rewriting) with its source. */
export function wrapUntrusted(text: string, source: string): Untrusted {
  if (source.trim() === '') throw new Error('untrusted text needs a source');
  return Object.freeze({ untrusted: true, source, text });
}
