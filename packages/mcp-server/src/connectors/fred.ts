import { fail, ok, type ToolResult } from '../core/errors.js';
import type { Sourced } from '../core/provenance.js';
import type { Clock, Connector, ConnectorContext } from './base.js';
import { wrapUntrusted } from '../core/untrusted.js';
import { PERIOD, SourceClient, finishSeries, inferFrequency, invalid, isRecord, provenanceFor, safeId, type Series } from './series.js';

export interface FredQuery {
  seriesId: string;
}

/**
 * FRED API `series/observations`. Needs a free API key. Missing values are "." and are skipped
 * and counted. The fixture is constructed from the documented format until the H6 live smoke run.
 * Terms: not audited. The FRED terms page timed out on automated reads, and some FRED series are third-party
 * copyrighted (docs/data-source-terms.md).
 */
export function fred(o: { clock?: Clock; apiKey?: string; cacheTtlMs?: number } = {}): Connector<FredQuery, Series> {
  const client = new SourceClient({ ...o, perSecond: 2 });
  return {
    id: 'fred',
    termsAudited: false,
    commercialUseAllowed: 'unknown',
    async fetch(q: FredQuery, ctx: ConnectorContext): Promise<ToolResult<Sourced<Series>>> {
      if (!o.apiKey) return fail('NOT_CONFIGURED', 'FRED needs an API key (set it in the server configuration)', false);
      if (!safeId(q.seriesId, /^[A-Za-z0-9_.]{1,40}$/)) return invalid('seriesId');
      const publicUrl = `https://api.stlouisfed.org/fred/series/observations?series_id=${q.seriesId}&file_type=json`;
      const url = `${publicUrl}&api_key=${encodeURIComponent(o.apiKey)}`;
      const r = await client.get(
        {
          url,
          secrets: [o.apiKey, encodeURIComponent(o.apiKey)],
          // FRED's own error wording is external text; report a validated code only (design §7).
          errorInBody: (b) =>
            isRecord(b) && 'error_message' in b
              ? `rejected the request${typeof b.error_code === 'number' && Number.isInteger(b.error_code) ? ` (error ${b.error_code})` : ''}; the series may not exist`
              : null,
        },
        ctx,
      );
      if (!r.ok) return r;
      const body = r.data;
      if (!isRecord(body) || !Array.isArray(body.observations)) {
        return fail('UPSTREAM_ERROR', 'FRED returned an unexpected payload', false);
      }
      const points: { date: string; value: number }[] = [];
      let missing = 0;
      for (const row of body.observations) {
        if (!isRecord(row) || typeof row.date !== 'string' || !PERIOD.test(row.date)) continue;
        const v = typeof row.value === 'string' && row.value !== '.' ? Number(row.value) : Number.NaN;
        if (Number.isFinite(v)) points.push({ date: row.date, value: v });
        else missing++;
      }
      if (points.length === 0) return fail('EMPTY_SERIES', `FRED has no observations for ${q.seriesId}`, false);
      const now = client.clock.now();
      const series = finishSeries(
        {
          id: q.seriesId,
          ...(typeof body.units === 'string' && body.units.trim() ? { unit: wrapUntrusted(body.units, 'FRED units') } : {}),
          frequency: inferFrequency(points.map((p) => p.date)),
          points,
          notes: missing ? [`${missing} missing observations (".") were left out`] : [],
        },
        now,
      );
      const asOf = typeof body.realtime_end === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.realtime_end) ? body.realtime_end : undefined;
      return ok(provenanceFor(series, 'FRED, Federal Reserve Bank of St. Louis', publicUrl, now, asOf));
    },
  };
}
