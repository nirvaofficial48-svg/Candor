import type { ConnectorContext } from '../connectors/base.js';
import { SourceClient, isRecord } from '../connectors/series.js';
import { fail, ok, type ToolResult } from '../core/errors.js';
import { sourced, type Sourced } from '../core/provenance.js';
import { wrapUntrusted, type Untrusted } from '../core/untrusted.js';

export type CitationStatus = 'verified' | 'not_found' | 'mismatch' | 'retracted' | 'preprint_published';

export interface CitationQuery {
  doi?: string;
  title?: string;
  authors?: string[];
  year?: number;
}

export interface MatchedWork {
  /** The registry's title: external text, untrusted. */
  title: Untrusted;
  year?: number;
  doi: string;
}

export interface CitationResult {
  status: CitationStatus;
  matched?: Sourced<MatchedWork>;
  /** The registry's abstract, if any: untrusted. Whether it supports a claim is NOT verified. */
  abstract?: Untrusted;
  /** Tool-generated explanations. Never contain registry text. */
  notes: string[];
}

interface WorkRecord {
  doi: string;
  title: string;
  years: number[];
  families: string[];
  type: string;
  retractionNotices: string[];
  abstract?: string;
  source: 'Crossref' | 'OpenAlex';
}

const TITLE_MATCH = 0.8;

export function normaliseDoi(raw: string): string | null {
  const s = raw.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, '');
  return /^10\.\d{4,9}\/\S+$/.test(s) ? s.toLowerCase() : null;
}

function words(s: string): string[] {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length > 0 && w !== 'retracted');
}

/** Dice similarity of word bags, 0..1. */
export function titleSimilarity(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  if (wa.length === 0 || wb.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const w of wa) counts.set(w, (counts.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of wb) {
    const c = counts.get(w) ?? 0;
    if (c > 0) {
      shared++;
      counts.set(w, c - 1);
    }
  }
  return (2 * shared) / (wa.length + wb.length);
}

function yearsOf(m: Record<string, unknown>): number[] {
  const out = new Set<number>();
  for (const k of ['issued', 'published-print', 'published-online', 'published', 'posted']) {
    const d = m[k];
    const parts: unknown = isRecord(d) && Array.isArray(d['date-parts']) ? d['date-parts'][0] : undefined;
    const y: unknown = Array.isArray(parts) ? parts[0] : undefined;
    if (typeof y === 'number' && Number.isInteger(y)) out.add(y);
  }
  return [...out].sort((a, b) => a - b);
}

function fromCrossref(body: unknown): WorkRecord | null {
  const m = isRecord(body) ? body.message : undefined;
  if (!isRecord(m) || typeof m.DOI !== 'string') return null;
  const title = Array.isArray(m.title) && typeof m.title[0] === 'string' ? m.title[0] : '';
  const families = Array.isArray(m.author) ? m.author.filter(isRecord).map((a) => (typeof a.family === 'string' ? a.family : typeof a.name === 'string' ? a.name : '')).filter(Boolean) : [];
  const updates = Array.isArray(m['updated-by']) ? m['updated-by'].filter(isRecord) : [];
  const retractionNotices = updates
    .filter((u) => typeof u.type === 'string' && /retraction|withdrawal/i.test(u.type))
    .map((u) => (typeof u.DOI === 'string' ? u.DOI : ''))
    .filter((d) => normaliseDoi(d) !== null);
  return {
    doi: m.DOI.toLowerCase(),
    title,
    years: yearsOf(m),
    families,
    type: typeof m.type === 'string' ? m.type : '',
    retractionNotices,
    ...(typeof m.abstract === 'string' ? { abstract: m.abstract } : {}),
    source: 'Crossref',
  };
}

interface OpenAlexWork {
  doi?: string;
  title: string;
  year?: number;
  retracted: boolean;
  hasPublishedVersion: boolean;
}

function fromOpenAlex(body: unknown): OpenAlexWork | null {
  if (!isRecord(body) || typeof body.id !== 'string') return null;
  const doi = typeof body.doi === 'string' ? normaliseDoi(body.doi) : null;
  const locations = Array.isArray(body.locations) ? body.locations.filter(isRecord) : [];
  return {
    ...(doi ? { doi } : {}),
    title: typeof body.title === 'string' ? body.title : '',
    ...(typeof body.publication_year === 'number' ? { year: body.publication_year } : {}),
    retracted: body.is_retracted === true,
    hasPublishedVersion: locations.some((l) => l.version === 'publishedVersion'),
  };
}

/**
 * Citation verification against Crossref, with OpenAlex as fallback and second opinion (both keyless, checked live
 * 2026-12-10). It verifies existence and metadata only. A registry outage is an error, never "not_found".
 */
export function createCitationVerifier(ctx: ConnectorContext): (c: CitationQuery) => Promise<ToolResult<CitationResult>> {
  const crossref = new SourceClient({ clock: ctx.clock, perSecond: 5 });
  const openalex = new SourceClient({ clock: ctx.clock, perSecond: 2 });
  const retrievedAt = () => new Date(ctx.clock.now()).toISOString();
  const doiPath = (doi: string) => doi.split('/').map(encodeURIComponent).join('/');

  async function byDoi(doi: string, q: CitationQuery, notes: string[]): Promise<ToolResult<CitationResult>> {
    const cr = await crossref.get({ url: `https://api.crossref.org/works/${doiPath(doi)}` }, ctx);
    if (!cr.ok && cr.error.code !== 'NOT_FOUND') return cr;
    const oa = await openalex.get({ url: `https://api.openalex.org/works/doi:${doiPath(doi)}` }, ctx);
    if (!oa.ok && oa.error.code !== 'NOT_FOUND') notes.push(`OpenAlex could not be checked (${oa.error.code}), so retraction status comes from Crossref only`);
    const oaWork = oa.ok ? fromOpenAlex(oa.data) : null;
    let rec = cr.ok ? fromCrossref(cr.data) : null;
    if (cr.ok && rec === null) return fail('UPSTREAM_ERROR', 'Crossref returned an unexpected record', false);
    if (rec === null && oaWork !== null) {
      rec = { doi, title: oaWork.title, years: oaWork.year ? [oaWork.year] : [], families: [], type: '', retractionNotices: [], source: 'OpenAlex' };
      notes.push('not registered with Crossref; record found in OpenAlex');
    }
    if (rec === null) {
      notes.push('neither Crossref nor OpenAlex knows this DOI; check it for typos');
      return ok({ status: 'not_found', notes });
    }

    const firstYear = rec.years[0]; // earliest registered date (issued / online / print)
    const matchedOf = (w: { title: string; doi: string; year?: number }, source: string): Sourced<MatchedWork> =>
      sourced(
        { title: wrapUntrusted(w.title, `${source} ${w.doi}`), doi: w.doi, ...(w.year !== undefined ? { year: w.year } : {}) },
        { kind: 'sourced', source, url: `https://doi.org/${w.doi}`, retrievedAt: retrievedAt() },
      );
    const matched = matchedOf({ title: rec.title, doi: rec.doi, ...(firstYear !== undefined ? { year: firstYear } : {}) }, rec.source);
    const base = {
      matched,
      ...(rec.abstract ? { abstract: wrapUntrusted(rec.abstract, `${rec.source} ${rec.doi}`) } : {}),
    };

    if (rec.retractionNotices.length > 0 || oaWork?.retracted === true) {
      notes.push(
        rec.retractionNotices.length
          ? `retracted; retraction notice: ${rec.retractionNotices.map((d) => `https://doi.org/${d.toLowerCase()}`).join(', ')}`
          : 'marked retracted in OpenAlex',
      );
      return ok({ status: 'retracted', ...base, notes });
    }

    if (rec.type === 'posted-content' && oaWork?.doi && oaWork.doi !== rec.doi && oaWork.hasPublishedVersion) {
      notes.push(`this DOI is a preprint; a published version exists (https://doi.org/${oaWork.doi}). Cite the published version and check whether results changed.`);
      return ok({
        status: 'preprint_published',
        matched: matchedOf({ title: oaWork.title, doi: oaWork.doi, ...(oaWork.year !== undefined ? { year: oaWork.year } : {}) }, 'OpenAlex'),
        notes,
      });
    }
    if (rec.type === 'posted-content') notes.push('this is a preprint (not peer reviewed); no published version was found');

    const problems: string[] = [];
    if (q.title !== undefined && q.title.trim() && rec.title && titleSimilarity(q.title, rec.title) < TITLE_MATCH) {
      problems.push('the title given does not match the title registered for this DOI');
    }
    if (q.year !== undefined && rec.years.length && !rec.years.includes(q.year)) {
      problems.push(`year ${q.year} given; the registry has ${rec.years.join(' / ')}`);
    }
    if (q.authors?.length && rec.families.length) {
      const fam = new Set(rec.families.flatMap((f) => words(f)));
      const anyHit = q.authors.some((a) => words(a).some((w) => fam.has(w)));
      if (!anyHit) problems.push('none of the authors given appear in the registered author list');
    }
    if (problems.length) {
      notes.push(...problems);
      return ok({ status: 'mismatch', ...base, notes });
    }
    notes.push('existence and metadata verified; whether the paper supports the claim is not verified');
    return ok({ status: 'verified', ...base, notes });
  }

  return async (q) => {
    const notes: string[] = [];
    if (q.doi !== undefined) {
      const doi = normaliseDoi(q.doi);
      if (doi === null) return fail('INVALID_INPUT', 'that is not a DOI (expected something like 10.1234/abcd)', false);
      return byDoi(doi, q, notes);
    }
    const title = q.title?.trim();
    if (!title) return fail('INVALID_INPUT', 'give a DOI or a title to look up', false);
    if (title.length > 500) return fail('INVALID_INPUT', 'title is longer than 500 characters', false);
    const s = await crossref.get({ url: `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(title)}&rows=5` }, ctx);
    if (!s.ok) return s;
    const items = isRecord(s.data) && isRecord(s.data.message) && Array.isArray(s.data.message.items) ? s.data.message.items.filter(isRecord) : null;
    if (items === null) return fail('UPSTREAM_ERROR', 'Crossref search returned an unexpected payload', false);
    let best: { doi: string; sim: number } | null = null;
    for (const it of items) {
      const t = Array.isArray(it.title) && typeof it.title[0] === 'string' ? it.title[0] : '';
      const doi = typeof it.DOI === 'string' ? normaliseDoi(it.DOI) : null;
      if (!doi || !t) continue;
      const sim = titleSimilarity(title, t);
      if (best === null || sim > best.sim) best = { doi, sim };
    }
    if (best === null || best.sim < TITLE_MATCH) {
      notes.push('no registered work has a title close to the one given; it may not exist, or the title may be misremembered');
      return ok({ status: 'not_found', notes });
    }
    notes.push('found by title search');
    return byDoi(best.doi, q, notes);
  };
}
