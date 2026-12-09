import { fail, ok, type ToolResult } from '../core/errors.js';
import type { Sourced } from '../core/provenance.js';
import type { Clock, Connector, ConnectorContext } from './base.js';
import { SourceClient, finishSeries, invalid, isRecord, provenanceFor, safeId, type Series, type SeriesPoint } from './series.js';

export interface ImfQuery {
  indicator: string;
  country: string;
}

/**
 * IMF DataMapper API v1 (keyless; World Economic Outlook indicators). Verified live 2026-12-10:
 * - the country path segment did not filter (229 countries came back), so we select the country ourselves;
 * - values run to 2031 with no estimate/projection label, so years from the retrieval year onward are flagged
 *   as projections (WEO convention: the current year onward are forecasts).
 * Terms: not audited (the IMF terms page refused automated reads; docs/data-source-terms.md).
 */
export function imf(o: { clock?: Clock; cacheTtlMs?: number } = {}): Connector<ImfQuery, Series> {
  const client = new SourceClient({ ...o, perSecond: 1 });
  return {
    id: 'imf-datamapper',
    termsAudited: false,
    commercialUseAllowed: 'unknown',
    async fetch(q: ImfQuery, ctx: ConnectorContext): Promise<ToolResult<Sourced<Series>>> {
      if (!safeId(q.indicator, /^[A-Za-z0-9_]{1,40}$/)) return invalid('indicator');
      if (!safeId(q.country, /^[A-Z]{3}$/)) return invalid('country (ISO-3 code, e.g. USA)');
      const url = `https://www.imf.org/external/datamapper/api/v1/${q.indicator}/${q.country}`;
      const r = await client.get({ url }, ctx);
      if (!r.ok) return r;
      const values = isRecord(r.data) ? r.data.values : undefined;
      const byCountry = isRecord(values) ? values[q.indicator] : undefined;
      const series = isRecord(byCountry) ? byCountry[q.country] : undefined;
      if (!isRecord(series)) return fail('EMPTY_SERIES', `IMF has no ${q.indicator} values for ${q.country}`, false);

      const now = client.clock.now();
      const thisYear = new Date(now).getUTCFullYear();
      const points: SeriesPoint[] = [];
      for (const [year, v] of Object.entries(series)) {
        if (!/^\d{4}$/.test(year) || typeof v !== 'number' || !Number.isFinite(v)) continue;
        points.push(Number(year) >= thisYear ? { date: year, value: v, projection: true } : { date: year, value: v });
      }
      if (points.length === 0) return fail('EMPTY_SERIES', `IMF has no numeric ${q.indicator} values for ${q.country}`, false);
      const projected = points.filter((p) => p.projection === true).length;
      const result = finishSeries(
        {
          id: q.indicator,
          title: q.indicator,
          unit: '',
          frequency: 'A',
          points,
          notes: [
            ...(projected
              ? [`${projected} values (from ${thisYear} on) are IMF projections, not observations; the source does not label them, so they are flagged by year`]
              : []),
            'the most recent past years may also be IMF estimates; check the WEO database notes for this country',
          ],
        },
        now,
      );
      return ok(provenanceFor(result, 'IMF DataMapper (World Economic Outlook)', url, now));
    },
  };
}
