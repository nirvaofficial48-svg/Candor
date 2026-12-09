import { fail, ok, type ToolResult } from '../core/errors.js';
import type { Sourced } from '../core/provenance.js';
import type { Clock, Connector, ConnectorContext } from './base.js';
import { SourceClient, finishSeries, invalid, isRecord, provenanceFor, safeId, type Series } from './series.js';

export interface WorldBankQuery {
  country: string;
  indicator: string;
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
      const url = `https://api.worldbank.org/v2/country/${q.country}/indicator/${q.indicator}?format=json&per_page=1000`;
      const r = await client.get(
        {
          url,
          errorInBody: (b) => {
            const first: unknown = Array.isArray(b) ? b[0] : undefined;
            if (!isRecord(first) || !Array.isArray(first.message)) return null;
            const m: unknown = first.message[0];
            return isRecord(m) ? `${String(m.key)}: ${String(m.value)}` : 'the source reported an error';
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
      let title = q.indicator;
      let unit = '';
      let missing = 0;
      const points: { date: string; value: number }[] = [];
      for (const row of rows) {
        if (!isRecord(row)) continue;
        if (isRecord(row.indicator) && typeof row.indicator.value === 'string') title = row.indicator.value;
        if (typeof row.unit === 'string' && row.unit) unit = row.unit;
        if (typeof row.value === 'number' && typeof row.date === 'string') points.push({ date: row.date, value: row.value });
        else missing++;
      }
      if (points.length === 0) return fail('EMPTY_SERIES', `World Bank has only missing values for ${q.indicator} in ${q.country}`, false);
      const now = client.clock.now();
      const series = finishSeries(
        { id: q.indicator, title, unit, frequency: 'A', points, notes: missing ? [`${missing} periods have no value at the source`] : [] },
        now,
      );
      const publicUrl = `https://api.worldbank.org/v2/country/${q.country}/indicator/${q.indicator}?format=json`;
      const asOf = typeof meta.lastupdated === 'string' ? meta.lastupdated : undefined;
      return ok(provenanceFor(series, 'World Bank, World Development Indicators', publicUrl, now, asOf));
    },
  };
}
