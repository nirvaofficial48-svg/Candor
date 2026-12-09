import { describe, expect, it } from 'vitest';
import { createCitationVerifier } from '../src/tools/citation.js';
import { UntrustedSchema } from '../src/core/untrusted.js';
import { fixture, routed } from './helpers.js';

const NOW = Date.parse('2026-12-10T03:00:00Z');
const RURAL_DOI = '10.1111/j.1468-2257.2005.00284.x';
const RURAL_TITLE = 'A Note on Small Business Survival Rates in Rural Areas: The Case of Washington State';

function openalexRural(): unknown {
  const body = fixture('openalex-works.json') as { results: unknown[] };
  return body.results[1];
}

function ruralRoutes(): [string, unknown, number?][] {
  return [
    ['api.crossref.org/works/10.1111', fixture('crossref-work.json')],
    ['api.openalex.org/works/doi:10.1111', openalexRural()],
    ['api.crossref.org/works?query', fixture('crossref-search.json')],
  ];
}

describe('verifyCitation', () => {
  it('a correct DOI with matching title, year and author → verified, with the record sourced', async () => {
    const ctx = routed(ruralRoutes(), NOW);
    const r = await createCitationVerifier(ctx)({ doi: RURAL_DOI, title: RURAL_TITLE, year: 2005, authors: ['Forsyth'] });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.status).toBe('verified');
    expect(r.data.matched?.value).toMatchObject({ year: 2005, doi: RURAL_DOI });
    expect(UntrustedSchema.safeParse(r.data.matched?.value.title).success).toBe(true);
    expect(r.data.matched?.provenance[0]).toMatchObject({ kind: 'sourced', url: `https://doi.org/${RURAL_DOI}` });
  });

  it('accepts DOIs written as URLs or with a doi: prefix', async () => {
    const ctx = routed(ruralRoutes(), NOW);
    const v = createCitationVerifier(ctx);
    for (const doi of [`https://doi.org/${RURAL_DOI}`, `doi:${RURAL_DOI}`, RURAL_DOI.toUpperCase()]) {
      const r = await v({ doi });
      expect(r.ok && r.data.status, doi).toBe('verified');
    }
  });

  it('a typo in the DOI → not_found (both registries say 404)', async () => {
    const ctx = routed([], NOW); // every URL answers 404
    const r = await createCitationVerifier(ctx)({ doi: `${RURAL_DOI}x` });
    expect(r.ok && r.data.status).toBe('not_found');
    expect(r.ok && r.data.matched).toBeUndefined();
  });

  it('a retracted paper → retracted (Crossref update notice from Retraction Watch)', async () => {
    const ctx = routed(
      [
        ['api.crossref.org/works/10.1016', fixture('crossref-retracted.json')],
        ['api.openalex.org/works/doi:10.1016', fixture('openalex-retracted.json')],
      ],
      NOW,
    );
    const r = await createCitationVerifier(ctx)({ doi: '10.1016/S0140-6736(97)11096-0', year: 1998, authors: ['Wakefield'] });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.status).toBe('retracted');
    expect(r.data.notes.join(' ')).toContain('10.1016/s0140-6736(10)60175-4');
  });

  it('retraction flagged only by OpenAlex is still reported', async () => {
    const cr = fixture('crossref-retracted.json') as { message: Record<string, unknown> };
    delete cr.message['updated-by'];
    const ctx = routed([['api.crossref.org/works/10.1016', cr], ['api.openalex.org/works/doi:10.1016', fixture('openalex-retracted.json')]], NOW);
    const r = await createCitationVerifier(ctx)({ doi: '10.1016/S0140-6736(97)11096-0' });
    expect(r.ok && r.data.status).toBe('retracted');
  });

  it('a preprint later published → preprint_published, pointing to the published version', async () => {
    const ctx = routed(
      [
        ['api.crossref.org/works/10.1101', fixture('crossref-preprint.json')],
        ['api.openalex.org/works/doi:10.1101', fixture('openalex-preprint-merged.json')],
      ],
      NOW,
    );
    const r = await createCitationVerifier(ctx)({ doi: '10.1101/2020.03.22.002386' });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.status).toBe('preprint_published');
    expect(r.data.matched?.value).toMatchObject({ doi: '10.1038/s41586-020-2286-9', year: 2020 });
    expect(r.data.matched?.value.title.text).toMatch(/protein interaction map/);
  });

  it('a title match with the wrong year → mismatch, saying which field', async () => {
    const ctx = routed(ruralRoutes(), NOW);
    const r = await createCitationVerifier(ctx)({ title: RURAL_TITLE, year: 2009 });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.status).toBe('mismatch');
    expect(r.data.notes.join(' ')).toMatch(/year 2009.*2005/);
    expect(r.data.matched?.value.doi).toBe(RURAL_DOI);
  });

  it('title only, correct year → verified via search', async () => {
    const ctx = routed(ruralRoutes(), NOW);
    const r = await createCitationVerifier(ctx)({ title: RURAL_TITLE, year: 2005 });
    expect(r.ok && r.data.status).toBe('verified');
  });

  it('a DOI that belongs to a different paper than the title → mismatch', async () => {
    const ctx = routed(ruralRoutes(), NOW);
    const r = await createCitationVerifier(ctx)({ doi: RURAL_DOI, title: 'Deep learning improves retail demand forecasts' });
    expect(r.ok && r.data.status).toBe('mismatch');
    if (r.ok) expect(r.data.notes.join(' ')).toMatch(/title/);
  });

  it('wrong author → mismatch', async () => {
    const ctx = routed(ruralRoutes(), NOW);
    const r = await createCitationVerifier(ctx)({ doi: RURAL_DOI, authors: ['Nakamura'] });
    expect(r.ok && r.data.status).toBe('mismatch');
  });

  it('a title with no close match → not_found, and candidate titles are not echoed into notes', async () => {
    const ctx = routed(ruralRoutes(), NOW);
    const r = await createCitationVerifier(ctx)({ title: 'Quantum widget economics on Mars' });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.status).toBe('not_found');
    expect(r.data.notes.join(' ')).not.toMatch(/Rural|Washington/);
  });

  it('a registry outage is an error, never "not_found"', async () => {
    const ctx = routed([['api.crossref.org', { message: 'down' }, 503]], NOW);
    const r = await createCitationVerifier(ctx)({ doi: RURAL_DOI });
    expect(r.ok).toBe(false);
  });

  it('nothing to look up, or a malformed DOI → INVALID_INPUT without fetching', async () => {
    const ctx = routed([], NOW);
    const v = createCitationVerifier(ctx);
    for (const c of [{}, { doi: 'abc' }, { title: '  ' }]) {
      const r = await v(c);
      expect(r.ok ? 'OK' : r.error.code, JSON.stringify(c)).toBe('INVALID_INPUT');
    }
    expect(ctx.calls).toHaveLength(0);
  });
});
