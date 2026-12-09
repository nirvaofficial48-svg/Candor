import { readFileSync } from 'node:fs';

/** Prompt-injection strings (test/fixtures/injection-corpus.json) and the leak check shared by the injection and contract suites. */
export const CORPUS = JSON.parse(readFileSync(new URL('./fixtures/injection-corpus.json', import.meta.url), 'utf8')) as string[];

/** Replace every untrusted envelope with null: what remains is text the tools generated themselves. */
export function outsideEnvelopes(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(outsideEnvelopes);
  if (typeof v === 'object' && v !== null) {
    if ((v as { untrusted?: unknown }).untrusted === true) return null;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, outsideEnvelopes(x)]));
  }
  return v;
}

export function leaked(result: unknown, s: string): boolean {
  const outside = JSON.stringify(outsideEnvelopes(result));
  const escaped = JSON.stringify(s).slice(1, -1);
  return outside.includes(escaped) || outside.includes(s);
}
