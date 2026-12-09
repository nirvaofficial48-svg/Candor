import type { Connector, ConnectorContext } from '../connectors/base.js';
import { imf } from '../connectors/imf.js';
import type { Series } from '../connectors/series.js';
import { worldBank } from '../connectors/worldBank.js';
import { fail, ok, type ToolResult } from '../core/errors.js';
import { sourced, type Sourced } from '../core/provenance.js';
import type { Untrusted } from '../core/untrusted.js';

export interface Forecast {
  institution: string;
  /** Date the institution published (or last revised) this forecast. */
  publishedOn: string;
  /** Forecast year. */
  horizon: string;
  value: number;
  /** Unit, from Candor's topic mapping (checked against each source's metadata on 2026-12-10). */
  unit: string;
  /** The source's own name for what is measured (definitions differ): external text, untrusted. */
  measure?: Untrusted;
  /** Published more than OUTDATED_MONTHS months ago. */
  outdated: boolean;
}

export interface ForecastResult {
  forecasts: Sourced<Forecast>[];
  /** Range across institutions for the same horizon. Deliberately no average. */
  disagreement?: Sourced<{ min: number; max: number; note: string }>;
  unavailable: { institution: string; reason: string }[];
  notes: string[];
}

export interface ForecastQuery {
  topic: string;
  /** ISO-3 country code, e.g. USA. */
  geography?: string;
  /** Forecast year, e.g. "2027". Default: next calendar year. */
  horizon?: string;
}

export const OUTDATED_MONTHS = 18;

interface Provider {
  institution: (s: Sourced<Series> | null) => string;
  fetch: (country: string, ctx: ConnectorContext) => Promise<ToolResult<Sourced<Series>>>;
  unit: string;
}

/** Topics with at least one verified forecast provider (checked live 2026-12-10). */
const TOPICS: Readonly<Record<string, { aliases: RegExp; providers: (c: Connectors) => Provider[] }>> = {
  'gdp growth': {
    aliases: /\b(gdp|economic growth|growth of the economy|real growth)\b/i,
    providers: (c) => [imfProvider(c.imf, 'NGDP_RPCH', 'annual percent change'), wbGepProvider(c.wb, 'NYGDPMKTPKDZ', 'annual percent change')],
  },
  inflation: { aliases: /\b(inflation|consumer prices?|cpi)\b/i, providers: (c) => [imfProvider(c.imf, 'PCPIPCH', 'annual percent change')] },
  unemployment: { aliases: /\b(unemployment|jobless)\b/i, providers: (c) => [imfProvider(c.imf, 'LUR', 'percent of the labour force')] },
};

export const FORECAST_TOPICS = Object.keys(TOPICS);

interface Connectors {
  imf: Connector<{ indicator: string; country: string }, Series>;
  wb: Connector<{ country: string; indicator: string; source?: string }, Series>;
}

function imfProvider(c: Connectors['imf'], indicator: string, unit: string): Provider {
  return {
    unit,
    institution: (s) => {
      const src = s?.provenance[0]?.source;
      return src?.startsWith('IMF World Economic Outlook') ? src : 'IMF World Economic Outlook';
    },
    fetch: (country, ctx) => c.fetch({ indicator, country }, ctx),
  };
}

function wbGepProvider(c: Connectors['wb'], indicator: string, unit: string): Provider {
  return {
    institution: () => 'World Bank Global Economic Prospects',
    fetch: (country, ctx) => c.fetch({ country, indicator, source: '27' }, ctx),
    unit,
  };
}

function monthsBetween(isoDate: string, now: number): number {
  const t = Date.parse(isoDate);
  return (now - t) / (30.4375 * 86_400_000);
}

/** Forecast lookup over the official connectors. Each institution is reported separately with its date; nothing is averaged. */
export function createForecastLookup(ctx: ConnectorContext): (q: ForecastQuery) => Promise<ToolResult<ForecastResult>> {
  const connectors: Connectors = { imf: imf({ clock: ctx.clock }), wb: worldBank({ clock: ctx.clock }) };
  return async (q) => {
    const topicKey = Object.keys(TOPICS).find((k) => k === q.topic.trim().toLowerCase() || TOPICS[k]?.aliases.test(q.topic));
    const topic = topicKey === undefined ? undefined : TOPICS[topicKey];
    if (topicKey === undefined || topic === undefined) {
      return fail('NOT_FOUND', `no forecast source for "${q.topic}". Supported topics: ${FORECAST_TOPICS.join(', ')}`, false);
    }
    const country = q.geography?.trim().toUpperCase();
    if (!country || !/^[A-Z]{3}$/.test(country)) {
      return fail('INVALID_INPUT', 'geography is required as an ISO-3 country code (e.g. USA, DEU, IND)', false);
    }
    const now = ctx.clock.now();
    const notes: string[] = [];
    let horizon = q.horizon?.trim();
    if (!horizon) {
      horizon = String(new Date(now).getUTCFullYear() + 1);
      notes.push(`no horizon given; using ${horizon}`);
    }
    if (!/^\d{4}$/.test(horizon)) return fail('INVALID_INPUT', 'horizon must be a year, e.g. 2027', false);

    const forecasts: Sourced<Forecast>[] = [];
    const unavailable: ForecastResult['unavailable'] = [];
    const providers = topic.providers(connectors);
    const results = await Promise.all(providers.map((p) => p.fetch(country, ctx)));
    results.forEach((r, i) => {
      const p = providers[i];
      if (p === undefined) return;
      if (!r.ok) {
        unavailable.push({ institution: p.institution(null), reason: `${r.error.code}: ${r.error.message}` });
        return;
      }
      const institution = p.institution(r.data);
      const prov = r.data.provenance[0];
      const point = r.data.value.points.find((pt) => pt.date === horizon);
      if (point === undefined) {
        unavailable.push({ institution, reason: `no value for ${horizon}` });
        return;
      }
      if (point.projection !== true) {
        unavailable.push({ institution, reason: `the ${horizon} value is an observation or estimate at the source, not a forecast` });
        return;
      }
      if (prov?.asOf === undefined) {
        unavailable.push({ institution, reason: 'publication date unknown, so how current the forecast is cannot be judged' });
        return;
      }
      const outdated = monthsBetween(prov.asOf, now) > OUTDATED_MONTHS;
      if (outdated) notes.push(`${institution} forecast was published ${prov.asOf}, over ${OUTDATED_MONTHS} months ago: outdated`);
      forecasts.push(
        sourced(
          {
            institution,
            publishedOn: prov.asOf,
            horizon,
            value: point.value,
            unit: p.unit,
            ...(r.data.value.title ? { measure: r.data.value.title } : {}),
            outdated,
          },
          prov,
        ),
      );
    });

    const result: ForecastResult = { forecasts, unavailable, notes };
    if (forecasts.length >= 2) {
      const values = forecasts.map((f) => f.value.value);
      result.disagreement = sourced(
        {
          min: Math.min(...values),
          max: Math.max(...values),
          note: 'Range across institutions, not an average. Their definitions, methods and publication dates are different; compare the "measure" and "publishedOn" fields.',
        },
        { kind: 'computed', source: 'Candor: lowest and highest of the forecasts listed', retrievedAt: new Date(now).toISOString() },
      );
    }
    return ok(result);
  };
}
