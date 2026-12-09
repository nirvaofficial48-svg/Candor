import type { ConnectorContext } from '../connectors/base.js';
import { SourceClient, isRecord } from '../connectors/series.js';
import { fail, ok, type ToolResult } from '../core/errors.js';
import { sourced, type Sourced } from '../core/provenance.js';
import { wrapUntrusted, type Untrusted } from '../core/untrusted.js';

export interface EvidenceItem {
  /** External text: untrusted, like the summary. */
  title: Untrusted;
  /** The abstract as the source publishes it. Absent when the source has none; never generated. */
  summary?: Untrusted;
  year?: number;
  doi?: string;
  type?: string;
  retracted: boolean;
}

export interface EvidenceResult {
  items: Sourced<EvidenceItem>[];
  notes: string[];
}

export const EVIDENCE_SOURCES = ['openalex'] as const;

/** Rebuild an abstract from OpenAlex's inverted index (word → positions). */
export function abstractFromIndex(index: unknown): string | null {
  if (!isRecord(index)) return null;
  const words: [number, string][] = [];
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue;
    for (const p of positions) if (typeof p === 'number' && Number.isInteger(p) && p >= 0) words.push([p, word]);
  }
  if (words.length === 0) return null;
  return words
    .sort((a, b) => a[0] - b[0])
    .map(([, w]) => w)
    .join(' ');
}

/**
 * Literature search over OpenAlex (keyless; shares a small free daily budget per IP; checked live 2026-12-10).
 * It finds works. Whether a work supports a claim is for the assistant to judge from the untrusted abstract.
 */
export function createEvidenceSearch(ctx: ConnectorContext): (q: { query: string; sources?: string[] }) => Promise<ToolResult<EvidenceResult>> {
  const client = new SourceClient({ clock: ctx.clock, perSecond: 2 });
  return async (q) => {
    const query = q.query.trim();
    if (!query) return fail('INVALID_INPUT', 'query is empty', false);
    if (query.length > 300) return fail('INVALID_INPUT', 'query is longer than 300 characters', false);
    const unknown = (q.sources ?? []).filter((s) => !(EVIDENCE_SOURCES as readonly string[]).includes(s));
    if (unknown.length) return fail('INVALID_INPUT', `unsupported sources: ${unknown.join(', ')}. Supported: ${EVIDENCE_SOURCES.join(', ')}`, false);

    const url =
      `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per_page=10` +
      '&select=id,doi,title,publication_year,abstract_inverted_index,is_retracted,type';
    const r = await client.get({ url }, ctx);
    if (!r.ok) return r;
    const results = isRecord(r.data) && Array.isArray(r.data.results) ? (r.data.results as unknown[]) : null;
    if (results === null) return fail('UPSTREAM_ERROR', 'OpenAlex returned an unexpected payload', false);

    const retrievedAt = new Date(ctx.clock.now()).toISOString();
    const items: Sourced<EvidenceItem>[] = [];
    let skipped = 0;
    for (const w of results) {
      if (!isRecord(w) || typeof w.id !== 'string' || !/^https:\/\/openalex\.org\/W\d+$/.test(w.id) || typeof w.title !== 'string') {
        skipped++;
        continue;
      }
      const doiUrl = typeof w.doi === 'string' && /^https:\/\/doi\.org\/10\.\S+$/.test(w.doi) ? w.doi : undefined;
      const origin = `OpenAlex ${w.id}`;
      const abstract = abstractFromIndex(w.abstract_inverted_index);
      const item: EvidenceItem = {
        title: wrapUntrusted(w.title, origin),
        retracted: w.is_retracted === true,
        ...(abstract !== null ? { summary: wrapUntrusted(abstract, origin) } : {}),
        ...(typeof w.publication_year === 'number' ? { year: w.publication_year } : {}),
        ...(doiUrl ? { doi: doiUrl.slice('https://doi.org/'.length) } : {}),
        ...(typeof w.type === 'string' && /^[a-z][a-z-]{0,39}$/.test(w.type) ? { type: w.type } : {}),
      };
      items.push(sourced(item, { kind: 'sourced', source: 'OpenAlex', url: doiUrl ?? w.id, retrievedAt }));
    }
    const notes = [
      'Titles and summaries are the sources\' own text (untrusted). Whether a work supports a claim has not been checked.',
      ...(items.length === 0 ? ['no works found for this query; this is not evidence that none exist'] : []),
      ...(skipped ? [`${skipped} results had an unexpected shape and were left out`] : []),
      ...(items.some((i) => i.value.retracted) ? ['some works are marked retracted; do not rely on them'] : []),
    ];
    return ok({ items, notes });
  };
}
