import { readFileSync } from 'node:fs';
import type { Clock } from '../connectors/base.js';
import { isRecord } from '../connectors/series.js';
import { fail, ok, type ToolResult } from '../core/errors.js';
import { sourced, type Sourced } from '../core/provenance.js';

export interface BaseRate {
  /** Proportion between 0 and 1. */
  rate: number;
  /** Enterprises born in the birth year (the denominator), when published. */
  sampleSize?: number;
  period: string;
  caveats: string[];
  /** The official cell that was matched, in words. */
  matched: string;
}

export const BASE_RATE_METRICS = ['survival-1y', 'survival-2y', 'survival-3y', 'survival-4y', 'survival-5y'] as const;

interface Entry extends BaseRate {
  geo: string;
  nace: string;
  metric: string;
}

interface SourceInfo {
  name: string;
  url: string;
  retrievedAt: string;
  asOf: string;
}

const DATA_DIR = new URL('../data/', import.meta.url);
const EU = 'EU27_2020';

/** Words → NACE Rev. 2 sector in the curated extract. Order matters: specific before generic. */
const SECTORS: [string, RegExp][] = [
  ['I', /\b(restaurants?|caf[eé]s?|coffee (shop|bar)|bars?|pubs?|food trucks?|catering|hotels?|hostels?|guest ?house|b&b|accommodation|food service)\b/i],
  ['G47', /\b(retail|shops?|stores?|boutiques?|e-?commerce|online shop|webshop)\b/i],
  ['J', /\b(software|saas|apps?|tech|it services|media|publishing|telecom\w*|information|web ?site|platform)\b/i],
  ['M', /\b(consult\w*|agency|agencies|legal|law firm|accounting|accountants?|architects?|design studio|engineering firm|advertising|marketing)\b/i],
  ['F', /\b(construction|builders?|contractors?|renovation|plumb\w*|electricians?|roofing)\b/i],
  ['C', /\b(manufactur\w*|factory|factories|brewery|breweries|production plant)\b/i],
  ['H', /\b(transport\w*|logistics|delivery|deliveries|courier|trucking|haulage|taxi|warehous\w*)\b/i],
  ['N', /\b(cleaning|staffing|recruit\w*|travel agency|security services|call cent(er|re)|rental|leasing)\b/i],
  ['B-S_X_O_S94', /\b(business(es)?|start-?ups?|compan(y|ies)|enterprises?|firms?|ventures?|self-?employ\w*|small business)\b/i],
];

const GEOS: [string, RegExp][] = [
  [EU, /\b(eu|eu-?27|europe|european union)\b/i],
  ['DE', /\b(germany|german)\b/i],
  ['FR', /\b(france|french)\b/i],
  ['IT', /\b(italy|italian)\b/i],
  ['ES', /\b(spain|spanish)\b/i],
  ['NL', /\b(netherlands|dutch|holland)\b/i],
  ['PL', /\b(poland|polish)\b/i],
  ['SE', /\b(sweden|swedish)\b/i],
  ['AT', /\b(austria|austrian)\b/i],
  ['BE', /\b(belgium|belgian)\b/i],
  ['IE', /\b(ireland|irish)\b/i],
  ['PT', /\b(portugal|portuguese)\b/i],
  ['DK', /\b(denmark|danish)\b/i],
  ['FI', /\b(finland|finnish)\b/i],
  ['CZ', /\b(czechia|czech republic|czech)\b/i],
];

/** Places the extract does not cover; a match means "no data", never a fallback to another country. */
const UNCOVERED = /\b(united states|usa|u\.s\.|america|american|uk|united kingdom|britain|british|england|scotland|wales|india|indian|china|chinese|japan|japanese|canada|canadian|australia|australian|brazil|mexico|nigeria|kenya|south africa|singapore|indonesia|pakistan|bangladesh|philippines|vietnam|turkey|russia|korea|argentina|colombia|egypt|uae|dubai|israel|switzerland|swiss|norway|norwegian|greece|greek|hungary|romania|bulgaria|croatia|slovakia|slovenia|lithuania|latvia|estonia|luxembourg|malta|cyprus)\b/i;

let cache: { entries: Entry[]; source: SourceInfo } | null = null;

function load(): { entries: Entry[]; source: SourceInfo } {
  if (cache) return cache;
  const sources = JSON.parse(readFileSync(new URL('sources.json', DATA_DIR), 'utf8')) as unknown;
  const meta = isRecord(sources) ? sources['eurostat-bd-size'] : undefined;
  if (!isRecord(meta) || typeof meta.file !== 'string' || typeof meta.url !== 'string' || typeof meta.retrievedAt !== 'string' || typeof meta.name !== 'string') {
    throw new Error('src/data/sources.json is missing the eurostat-bd-size entry');
  }
  const js = JSON.parse(readFileSync(new URL(meta.file, DATA_DIR), 'utf8')) as unknown;
  const { entries, updated } = parseSurvival(js);
  cache = { entries, source: { name: meta.name, url: meta.url, retrievedAt: meta.retrievedAt, asOf: updated } };
  return cache;
}

interface Dim {
  codes: string[];
  labels: Record<string, string>;
}

/** Parse Eurostat JSON-stat 2.0 (bd_size) into survival-rate cells. Exported for tests. */
export function parseSurvival(js: unknown): { entries: Entry[]; updated: string } {
  if (!isRecord(js) || !Array.isArray(js.id) || !Array.isArray(js.size) || !isRecord(js.dimension) || !isRecord(js.value)) {
    throw new Error('not a JSON-stat dataset');
  }
  const ids = js.id.map(String);
  const size = js.size.map(Number);
  const dims: Record<string, Dim> = {};
  for (const id of ids) {
    const cat = isRecord(js.dimension[id]) ? js.dimension[id].category : undefined;
    if (!isRecord(cat) || !isRecord(cat.index)) throw new Error(`dimension ${id} has no index`);
    const index = cat.index;
    const codes = Object.keys(index).sort((a, b) => Number(index[a]) - Number(index[b]));
    const labels = isRecord(cat.label) ? Object.fromEntries(Object.entries(cat.label).map(([k, v]) => [k, String(v)])) : {};
    dims[id] = { codes, labels };
  }
  const values = js.value;
  const status = isRecord(js.status) ? js.status : {};
  const ext = isRecord(js.extension) && isRecord(js.extension.status) && isRecord(js.extension.status.label) ? js.extension.status.label : {};
  const at = (coord: Record<string, string>): string | null => {
    let i = 0;
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k] ?? '';
      const pos = dims[id]?.codes.indexOf(coord[id] ?? '') ?? -1;
      if (pos < 0) return null;
      i = i * (size[k] ?? 1) + pos;
    }
    return String(i);
  };
  const dim = (id: string): Dim => dims[id] ?? { codes: [], labels: {} };
  const indicatorLabel = dim('indic_sbs').labels.ENT_SRVLR_BRTH_PC ?? 'survival rate';
  const times = [...dim('time').codes].sort();
  const entries: Entry[] = [];
  for (const geo of dim('geo').codes) {
    for (const nace of dim('nace_r2').codes) {
      for (let n = 1; n <= 5; n++) {
        const base = { freq: 'A', sizeclas: 'TOTAL', nace_r2: nace, geo };
        let found: { t: string; key: string; v: number } | null = null;
        for (const t of [...times].reverse()) {
          const key = at({ ...base, age: `Y${n}`, indic_sbs: 'ENT_SRVLR_BRTH_PC', time: t });
          const v = key === null ? undefined : values[key];
          if (key !== null && typeof v === 'number') {
            found = { t, key, v };
            break;
          }
        }
        if (!found) continue;
        const birthYear = String(Number(found.t) - n);
        const bKey = at({ ...base, age: 'TOTAL', indic_sbs: 'ENT_BRTH_NR', time: birthYear });
        const births = bKey === null ? undefined : values[bKey];
        const flag = status[found.key];
        const flagText = typeof flag === 'string' && flag.trim() ? flag.trim().replace(/^\|/, '') : '';
        const flagLabel = flagText ? ((typeof ext[flagText] === 'string' ? ext[flagText] : undefined) ?? flagText) : '';
        const geoLabel = dim('geo').labels[geo] ?? geo;
        const naceLabel = dim('nace_r2').labels[nace] ?? nace;
        const caveats = [
          `Definition (Eurostat): ${indicatorLabel}.`,
          'This is the average for all new enterprises of any size in this sector and place, not a prediction for one business; adjust it for what you know about this one.',
          ...(flagLabel ? [`Eurostat flags this value: ${flagLabel}.`] : []),
        ];
        entries.push({
          geo,
          nace,
          metric: `survival-${n}y`,
          rate: found.v / 100,
          ...(typeof births === 'number' ? { sampleSize: births } : {}),
          period: `enterprises born in ${birthYear}, still active in ${found.t}`,
          caveats,
          matched: `${naceLabel}; ${geoLabel}; ${n}-year survival`,
        });
      }
    }
  }
  const updated = typeof js.updated === 'string' ? js.updated.slice(0, 10) : '';
  return { entries, updated };
}

export function baseRateTable(): readonly BaseRate[] {
  return load().entries;
}

function normaliseMetric(m: string): string | null {
  const s = m.trim().toLowerCase();
  if ((BASE_RATE_METRICS as readonly string[]).includes(s)) return s;
  const words: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5' };
  const w = /(one|two|three|four|five)/.exec(s)?.[1];
  const n = /\b([1-5])\b|([1-5])\s*-?\s*y/.exec(s);
  const num = n?.[1] ?? n?.[2] ?? (w ? words[w] : undefined);
  return /surviv/.test(s) && num ? `survival-${num}y` : null;
}

const DAY = 86_400_000;

/** Official base rate for a reference class. Unknown classes or places → NO_BASE_RATE with what is available, never a guess. */
export function baseRateGet(q: { referenceClass: string; metric: string }, clock: Clock): ToolResult<Sourced<BaseRate>> {
  const { entries, source } = load();
  const geoNames = [...new Set(entries.map((e) => /; (.+); /.exec(e.matched)?.[1] ?? e.geo))];
  const available = `Available: new-enterprise survival in ${geoNames.join(', ')}; sectors: restaurants/hotels, retail shops, software/media, consulting/professional services, construction, manufacturing, transport/logistics, admin and support services, or all businesses.`;
  const metric = normaliseMetric(q.metric);
  if (metric === null) {
    return fail('NO_BASE_RATE', `no base rate for metric "${q.metric}". Available metrics: ${BASE_RATE_METRICS.join(', ')} (a failure rate is 1 minus survival).`, false);
  }
  const text = q.referenceClass;
  const sector = SECTORS.find(([, re]) => re.test(text))?.[0];
  if (sector === undefined) return fail('NO_BASE_RATE', `no base rate matches "${text}". ${available}`, false);
  const geoHit = GEOS.find(([, re]) => re.test(text))?.[0];
  const uncovered = UNCOVERED.exec(text)?.[0];
  const capitalisedPlace = /\bin (?:the )?([A-Z][a-z]+(?: [A-Z][a-z]+)?)/.exec(text)?.[1];
  if (geoHit === undefined && (uncovered !== undefined || capitalisedPlace !== undefined)) {
    return fail('NO_BASE_RATE', `no official base rate for ${uncovered ?? capitalisedPlace} in the curated data. ${available}`, false);
  }
  const geo = geoHit ?? EU;
  const entry = entries.find((e) => e.geo === geo && e.nace === sector && e.metric === metric);
  if (entry === undefined) return fail('NO_BASE_RATE', `the source publishes no ${metric} value for this sector and place. ${available}`, false);

  const caveats = [...entry.caveats];
  if (geoHit === undefined) caveats.push('No country was given, so this is the EU-27 aggregate; rates differ by country.');
  const now = clock.now();
  const ageDays = (now - Date.parse(source.retrievedAt)) / DAY;
  if (ageDays > 365) caveats.push(`The curated data was last refreshed on ${source.retrievedAt.slice(0, 10)}; newer figures may exist.`);
  const { rate, period, matched } = entry;
  const value: BaseRate = { rate, period, caveats, matched, ...(entry.sampleSize !== undefined ? { sampleSize: entry.sampleSize } : {}) };
  return ok(
    sourced(value, {
      kind: 'sourced',
      source: source.name,
      url: source.url,
      retrievedAt: new Date(Date.parse(source.retrievedAt)).toISOString(),
      ...(source.asOf ? { asOf: source.asOf } : {}),
    }),
  );
}
