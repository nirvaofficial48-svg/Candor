import { fail, ok, type ToolResult } from '../core/errors.js';
import type { Sourced } from '../core/provenance.js';
import type { Clock, Connector, ConnectorContext } from './base.js';
import { PERIOD, SourceClient, finishSeries, invalid, isRecord, label, provenanceFor, safeId, type Series, type SeriesPoint } from './series.js';

export interface WorldBankQuery {
  country: string;
  indicator: string;
  /** World Bank source id, e.g. "27" for Global Economic Prospects (forecasts). Default: World Development Indicators. */
  source?: string;
}

/**
 * World Bank Indicators API v2 (keyless). Verified live 2026-12-10: an invalid indicator answers HTTP 200 with
 * `[{"message":[...]}]`, and an empty result is `[meta, null]`.
 * Terms: not audited. The general site terms forbid using the APIs to "facilitate commercial uses",
 * and the dataset-specific terms could not be confirmed (docs/data-source-terms.md).
 */
export function worldBank(o: { clock?: Clock; cacheTtlMs?: number } = {}): Connector<WorldBankQuery, Series> {
  const client = new SourceClient({ ...o, perSecond: 2 });
  return {
    id: 'worldbank',
    termsAudited: false,
    commercialUseAllowed: 'unknown',
    async fetch(q: WorldBankQuery, ctx: ConnectorContext): Promise<ToolResult<Sourced<Series>>> {
      if (!safeId(q.country, /^[A-Za-z0-9]{2,3}$/)) return invalid('country');
      if (!safeId(q.indicator)) return invalid('indicator');
      if (q.source !== undefined && !/^\d{1,3}$/.test(q.source)) return invalid('source');
      const src = q.source === undefined ? '' : `&source=${q.source}`;
      const url = `https://api.worldbank.org/v2/country/${q.country}/indicator/${q.indicator}?format=json${src}&per_page=1000`;
      const r = await client.get(
        {
          url,
          errorInBody: (b) => {
            const first: unknown = Array.isArray(b) ? b[0] : undefined;
            if (!isRecord(first) || !Array.isArray(first.message)) return null;
            // The source's own wording is external text: report only a validated error code (design §7).
            const m: unknown = first.message[0];
            const id = isRecord(m) && typeof m.id === 'string' && /^\d{1,5}$/.test(m.id) ? m.id : undefined;
            if (id === '120') return 'rejected the query (error 120: a parameter value is not valid; check the country and indicator codes)';
            return id ? `rejected the query (error ${id})` : 'rejected the query';
          },
        },
        ctx,
      );
      if (!r.ok) return r;
      const body = r.data;
      if (!Array.isArray(body) || body.length < 2 || !isRecord(body[0])) {
        return fail('UPSTREAM_ERROR', 'World Bank returned an unexpected payload shape', false);
      }
      const meta = body[0];
      const rows: unknown = body[1];
      if (rows === null || (Array.isArray(rows) && rows.length === 0)) {
        return fail('EMPTY_SERIES', `World Bank has no observations for ${q.indicator} in ${q.country}`, false);
      }
      if (!Array.isArray(rows)) return fail('UPSTREAM_ERROR', 'World Bank returned an unexpected payload shape', false);
      if (typeof meta.pages === 'number' && meta.pages > 1) {
        return fail('UPSTREAM_ERROR', 'World Bank result spans several pages; refusing to return a partial series', false);
      }
      let titleText: unknown;
      let unitText: unknown;
      let missing = 0;
      let sourceName = 'World Bank, World Development Indicators';
      const points: SeriesPoint[] = [];
      for (const row of rows) {
        if (!isRecord(row)) continue;
        if (isRecord(row.indicator) && typeof row.indicator.value === 'string') titleText = row.indicator.value;
        if (typeof row.unit === 'string' && row.unit) unitText = row.unit;
        if (typeof row.value === 'number' && typeof row.date === 'string' && PERIOD.test(row.date)) {
          // obs_status "F" is the source's own forecast label (verified live on Global Economic Prospects, 2026-12-10).
          points.push(row.obs_status === 'F' ? { date: row.date, value: row.value, projection: true } : { date: row.date, value: row.value });
        } else missing++;
      }
      if (points.length === 0) return fail('EMPTY_SERIES', `World Bank has only missing values for ${q.indicator} in ${q.country}`, false);
      if (q.source === '27') sourceName = 'World Bank, Global Economic Prospects';
      else if (q.source !== undefined) sourceName = `World Bank, source ${q.source}`;
      const projected = points.filter((p) => p.projection === true).length;
      const notes = [
        ...(missing ? [`${missing} periods have no value at the source`] : []),
        ...(projected ? [`${projected} values are labelled forecasts by the source`] : []),
      ];
      const now = client.clock.now();
      const title = label(titleText, 'World Bank indicator name');
      const unit = label(unitText, 'World Bank unit');
      const series = finishSeries({ id: q.indicator, ...(title ? { title } : {}), ...(unit ? { unit } : {}), frequency: 'A', points, notes }, now);
      const publicUrl = `https://api.worldbank.org/v2/country/${q.country}/indicator/${q.indicator}?format=json${src}`;
      const asOf = typeof meta.lastupdated === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(meta.lastupdated) ? meta.lastupdated : undefined;
      return ok(provenanceFor(series, sourceName, publicUrl, now, asOf));
    },
  };
}
