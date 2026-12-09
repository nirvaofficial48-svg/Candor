import { fail, ok, type ToolResult } from '../core/errors.js';
import type { Sourced } from '../core/provenance.js';
import type { Clock, Connector, ConnectorContext } from './base.js';
import type { Untrusted } from '../core/untrusted.js';
import { SourceClient, finishSeries, invalid, isRecord, label, provenanceFor, safeId, type Series, type SeriesPoint } from './series.js';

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
const META_URL = 'https://www.imf.org/external/datamapper/api/v1/indicators';

interface IndicatorInfo {
  label?: Untrusted;
  unit?: Untrusted;
  /** e.g. "World Economic Outlook (October 2026)" */
  edition?: string;
  editionYear?: number;
  /** YYYY-MM-DD from the source's "last-modified" */
  lastModified?: string;
}

function readInfo(body: unknown, indicator: string): IndicatorInfo | null {
  const all = isRecord(body) ? body.indicators : undefined;
  const m = isRecord(all) ? all[indicator] : undefined;
  if (!isRecord(m)) return null;
  // The edition is rebuilt from validated parts, never copied: source text is untrusted (design §7).
  const ed = typeof m.source === 'string' ? /^World Economic Outlook \((January|April|July|October) ((?:19|20)\d{2})\)$/.exec(m.source.trim()) : null;
  const lm = typeof m['last-modified'] === 'string' ? /^(\d{4}-\d{2}-\d{2})(?:[ T][\d:]+)?$/.exec(m['last-modified'].trim()) : null;
  const lastModified = lm?.[1];
  const info: IndicatorInfo = {};
  const title = label(m.label, 'IMF indicator name');
  const unit = label(m.unit, 'IMF unit');
  if (title) info.label = title;
  if (unit) info.unit = unit;
  if (ed?.[1] && ed[2]) {
    info.edition = `World Economic Outlook (${ed[1]} ${ed[2]})`;
    info.editionYear = Number(ed[2]);
  }
  if (lastModified) info.lastModified = lastModified;
  return info;
}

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
      const meta = await client.get({ url: META_URL }, ctx);
      const info = meta.ok ? readInfo(meta.data, q.indicator) : null;
      const values = isRecord(r.data) ? r.data.values : undefined;
      const byCountry = isRecord(values) ? values[q.indicator] : undefined;
      const series = isRecord(byCountry) ? byCountry[q.country] : undefined;
      if (!isRecord(series)) return fail('EMPTY_SERIES', `IMF has no ${q.indicator} values for ${q.country}`, false);

      const now = client.clock.now();
      // Years from the edition's year on are projections in a WEO edition; without the edition, use the retrieval year.
      const thisYear = info?.editionYear ?? new Date(now).getUTCFullYear();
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
          ...(info?.label ? { title: info.label } : {}),
          ...(info?.unit ? { unit: info.unit } : {}),
          frequency: 'A',
          points,
          notes: [
            ...(projected
              ? [`${projected} values (from ${thisYear} on) are IMF projections, not observations; the source does not label them, so they are flagged by year`]
              : []),
            'the most recent past years may also be IMF estimates; check the WEO database notes for this country',
            ...(info ? [] : ['the WEO edition and its publication date are unknown (indicator metadata unavailable)']),
          ],
        },
        now,
      );
      return ok(provenanceFor(result, info?.edition ? `IMF ${info.edition}` : 'IMF DataMapper (World Economic Outlook)', url, now, info?.lastModified));
    },
  };
}
