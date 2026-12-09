import { fail, ok, type ToolResult } from '../core/errors.js';
import type { Sourced } from '../core/provenance.js';
import type { Clock, Connector, ConnectorContext } from './base.js';
import { PERIOD, SourceClient, finishSeries, invalid, isRecord, label, provenanceFor, safeId, type Series } from './series.js';

const CODE = /^[A-Za-z0-9_.@-]{1,40}$/;

export interface OecdQuery {
  /** e.g. "OECD.SDD.STES,DSD_STES@DF_CLI" */
  dataflow: string;
  /** SDMX key, one value per dimension, e.g. "USA.M.LI.IX._Z.AA.IX._Z.H" */
  key: string;
  /** e.g. "2020-01" */
  startPeriod?: string;
}

interface Dim {
  id: string;
  name: string;
  values: { id: string; name: string }[];
}

function readDims(structure: unknown): Dim[] | null {
  if (!isRecord(structure) || !isRecord(structure.dimensions) || !Array.isArray(structure.dimensions.observation)) return null;
  const dims: Dim[] = [];
  for (const d of structure.dimensions.observation) {
    if (!isRecord(d) || typeof d.id !== 'string' || !CODE.test(d.id) || !Array.isArray(d.values)) return null;
    const values: Dim['values'] = [];
    for (const v of d.values) {
      // Codes are used in tool-generated text, so they must look like codes; names stay external text.
      if (!isRecord(v) || typeof v.id !== 'string' || !CODE.test(v.id)) return null;
      values.push({ id: v.id, name: typeof v.name === 'string' ? v.name : v.id });
    }
    dims.push({ id: d.id, name: typeof d.name === 'string' ? d.name : d.id, values });
  }
  return dims;
}

/**
 * OECD SDMX REST API (keyless), SDMX-JSON 1.0 with all dimensions at observation level. Verified live 2026-12-10:
 * a partly wildcarded key returned 4 series interleaved, with periods out of order. So:
 * - more than one series is refused, listing the dimensions that differ, and never blended;
 * - points are sorted by period.
 * Terms: not audited (the OECD terms page refused automated reads; docs/data-source-terms.md).
 */
export function oecd(o: { clock?: Clock; cacheTtlMs?: number } = {}): Connector<OecdQuery, Series> {
  const client = new SourceClient({ ...o, perSecond: 1 });
  return {
    id: 'oecd-sdmx',
    termsAudited: false,
    commercialUseAllowed: 'unknown',
    async fetch(q: OecdQuery, ctx: ConnectorContext): Promise<ToolResult<Sourced<Series>>> {
      if (!safeId(q.dataflow, /^[A-Za-z0-9_.,@-]{1,120}$/)) return invalid('dataflow');
      if (!/^[A-Za-z0-9_+.-]{0,200}$/.test(q.key)) return invalid('key');
      if (q.startPeriod !== undefined && !/^\d{4}(-(Q[1-4]|\d{2}))?$/.test(q.startPeriod)) return invalid('startPeriod');
      const url =
        `https://sdmx.oecd.org/public/rest/data/${q.dataflow}/${q.key}?` +
        (q.startPeriod ? `startPeriod=${q.startPeriod}&` : '') +
        'dimensionAtObservation=AllDimensions&format=jsondata';
      const r = await client.get({ url }, ctx);
      if (!r.ok) return r;
      const data = isRecord(r.data) ? r.data.data : undefined;
      const structures: unknown[] = isRecord(data) && Array.isArray(data.structures) ? (data.structures as unknown[]) : [];
      const structure: unknown = isRecord(data) ? (data.structure ?? structures[0]) : undefined;
      const dataSets: unknown[] = isRecord(data) && Array.isArray(data.dataSets) ? (data.dataSets as unknown[]) : [];
      const dataSet: unknown = dataSets[0];
      const dims = readDims(structure);
      if (!dims || !isRecord(dataSet) || !isRecord(dataSet.observations)) {
        return fail('UPSTREAM_ERROR', 'OECD returned an unexpected SDMX-JSON shape', false);
      }
      const timeIdx = dims.findIndex((d) => d.id === 'TIME_PERIOD');
      if (timeIdx < 0) return fail('UPSTREAM_ERROR', 'OECD response has no TIME_PERIOD dimension', false);

      const groups = new Map<string, { date: string; value: number }[]>();
      for (const [k, obs] of Object.entries(dataSet.observations)) {
        const idx = k.split(':').map(Number);
        const v: unknown = Array.isArray(obs) ? obs[0] : undefined;
        const date = dims[timeIdx]?.values[idx[timeIdx] ?? -1]?.id;
        if (typeof v !== 'number' || !Number.isFinite(v) || date === undefined || !PERIOD.test(date)) continue;
        const seriesKey = idx.filter((_, i) => i !== timeIdx).join(':');
        const list = groups.get(seriesKey) ?? [];
        list.push({ date, value: v });
        groups.set(seriesKey, list);
      }
      if (groups.size === 0) return fail('EMPTY_SERIES', `OECD has no observations for ${q.dataflow} / ${q.key}`, false);
      if (groups.size > 1) {
        const differing = dims
          .filter((d, i) => i !== timeIdx && d.values.length > 1)
          .map((d) => `${d.id} (${d.values.map((v) => v.id).join(', ')})`);
        return fail(
          'INVALID_INPUT',
          `the key matched ${groups.size} series; refusing to blend them. Specify: ${differing.join('; ')}`,
          false,
        );
      }
      const [seriesKey, points] = [...groups.entries()][0] ?? ['', []];
      const chosen = seriesKey.split(':').map(Number);
      const nonTime = dims.filter((_, i) => i !== timeIdx);
      const valueOf = (id: string) => {
        const pos = nonTime.findIndex((d) => d.id === id);
        return pos < 0 ? undefined : nonTime[pos]?.values[chosen[pos] ?? -1];
      };
      const measure = valueOf('MEASURE')?.name ?? q.dataflow;
      const extras = ['ADJUSTMENT', 'TRANSFORMATION'].map((id) => valueOf(id)?.name).filter((x): x is string => !!x && x !== 'Not applicable');
      const title = label([measure, ...extras].join(', '), 'OECD series name');
      const unit = label(valueOf('UNIT_MEASURE')?.name, 'OECD unit');
      const freq = valueOf('FREQ')?.id ?? '';
      const now = client.clock.now();
      const series = finishSeries(
        {
          id: `${q.dataflow}/${q.key}`,
          ...(title ? { title } : {}),
          ...(unit ? { unit } : {}),
          frequency: /^[A-Z]{1,2}$/.test(freq) ? freq : '',
          points,
        },
        now,
      );
      return ok(provenanceFor(series, 'OECD Data Explorer (SDMX API)', url, now));
    },
  };
}
