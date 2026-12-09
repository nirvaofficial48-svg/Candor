import { fail, ok, type ToolResult } from '../core/errors.js';
import type { Sourced } from '../core/provenance.js';
import type { Clock, Connector, ConnectorContext } from './base.js';
import { SourceClient, finishSeries, invalid, isRecord, provenanceFor, safeId, type Series } from './series.js';

export interface BlsQuery {
  seriesId: string;
}

function toDate(year: string, period: string): { date: string; freq: string } | null {
  let m = /^M(\d{2})$/.exec(period);
  if (m && m[1] !== '13') return { date: `${year}-${m[1]}`, freq: 'M' };
  m = /^Q0([1-4])$/.exec(period);
  if (m) return { date: `${year}-Q${m[1]}`, freq: 'Q' };
  if (period === 'A01') return { date: year, freq: 'A' };
  return null; // M13 annual averages and semi-annual periods are left out rather than mixed in
}

/**
 * BLS Public Data API. v1 needs no key (verified live 2026-12-10); v2 is used when a registration key is
 * configured. Verified live: an invalid series answers "REQUEST_SUCCEEDED" with a message and
 * empty data, which is reported as NOT_FOUND.
 * Terms: not audited (the BLS pages refused automated reads; docs/data-source-terms.md).
 */
export function bls(o: { clock?: Clock; apiKey?: string; cacheTtlMs?: number } = {}): Connector<BlsQuery, Series> {
  const client = new SourceClient({ ...o, perSecond: 1 });
  return {
    id: 'bls',
    termsAudited: false,
    commercialUseAllowed: 'unknown',
    async fetch(q: BlsQuery, ctx: ConnectorContext): Promise<ToolResult<Sourced<Series>>> {
      if (!safeId(q.seriesId, /^[A-Z0-9]{3,30}$/)) return invalid('seriesId');
      const publicUrl = `https://api.bls.gov/publicAPI/${o.apiKey ? 'v2' : 'v1'}/timeseries/data/${q.seriesId}`;
      const url = o.apiKey ? `${publicUrl}?registrationkey=${encodeURIComponent(o.apiKey)}` : publicUrl;
      const r = await client.get({ url, secrets: o.apiKey ? [o.apiKey, encodeURIComponent(o.apiKey)] : [] }, ctx);
      if (!r.ok) return r;
      const body = r.data;
      if (!isRecord(body)) return fail('UPSTREAM_ERROR', 'BLS returned an unexpected payload', false);
      const messages = Array.isArray(body.message) ? body.message.map(String) : [];
      if (body.status !== 'REQUEST_SUCCEEDED') {
        return fail('UPSTREAM_ERROR', `BLS did not process the request: ${messages.join('; ') || String(body.status)}`, true);
      }
      const results = isRecord(body.Results) && Array.isArray(body.Results.series) ? body.Results.series : [];
      const s: unknown = results[0];
      const data = isRecord(s) && Array.isArray(s.data) ? s.data : [];
      if (data.length === 0) {
        return messages.length > 0
          ? fail('NOT_FOUND', `BLS: ${messages.join('; ')}`, false)
          : fail('EMPTY_SERIES', `BLS has no observations for ${q.seriesId}`, false);
      }
      const points: { date: string; value: number }[] = [];
      let frequency = '';
      let skipped = 0;
      for (const row of data) {
        if (!isRecord(row) || typeof row.year !== 'string' || typeof row.period !== 'string') continue;
        const d = toDate(row.year, row.period);
        const v = Number(row.value);
        if (d === null || typeof row.value !== 'string' || !Number.isFinite(v)) {
          skipped++;
          continue;
        }
        frequency ||= d.freq;
        points.push({ date: d.date, value: v });
      }
      if (points.length === 0) return fail('EMPTY_SERIES', `BLS returned no usable observations for ${q.seriesId}`, false);
      const now = client.clock.now();
      const series = finishSeries(
        {
          id: q.seriesId,
          title: q.seriesId,
          unit: '',
          frequency,
          points,
          notes: [
            ...(messages.length ? [`BLS notes: ${messages.join('; ')}`] : []),
            ...(skipped ? [`${skipped} rows (annual averages or unparsable values) were left out`] : []),
          ],
        },
        now,
      );
      return ok(provenanceFor(series, 'U.S. Bureau of Labor Statistics', publicUrl, now));
    },
  };
}
