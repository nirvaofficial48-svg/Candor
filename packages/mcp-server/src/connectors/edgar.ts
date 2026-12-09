import { fail, ok, type ToolResult } from '../core/errors.js';
import type { Sourced } from '../core/provenance.js';
import type { Clock, Connector, ConnectorContext } from './base.js';
import { SourceClient, isRecord, provenanceFor } from './series.js';

export interface EdgarQuery {
  /** SEC Central Index Key, with or without leading zeros. */
  cik: string;
}

const asArray = (v: unknown): unknown[] | null => (Array.isArray(v) ? (v as unknown[]) : null);

export interface Filing {
  accessionNumber: string;
  form: string;
  filingDate: string;
  reportDate?: string;
  primaryDocument: string;
  url: string;
}

/**
 * SEC EDGAR submissions API (data.sec.gov). SEC fair-access rules require a User-Agent that identifies the
 * requester with a contact address, and cap automated access at 10 requests per second. Both are enforced here.
 * The contact comes from configuration and is never invented. The SEC page could not be read
 * automatically on 2026-12-10, so the 10/s figure is unverified (docs/data-source-terms.md).
 */
export function edgar(o: { clock?: Clock; userAgent?: string; cacheTtlMs?: number } = {}): Connector<EdgarQuery, Filing[]> {
  const client = new SourceClient({ ...o, perSecond: 10 });
  return {
    id: 'sec-edgar',
    termsAudited: false,
    commercialUseAllowed: 'unknown',
    async fetch(q: EdgarQuery, ctx: ConnectorContext): Promise<ToolResult<Sourced<Filing[]>>> {
      if (!o.userAgent) {
        return fail('NOT_CONFIGURED', 'SEC EDGAR requires a User-Agent with a contact address (set it in the server configuration)', false);
      }
      if (!/^\d{1,10}$/.test(q.cik)) return fail('INVALID_INPUT', 'cik must be 1-10 digits', false);
      const cik10 = q.cik.padStart(10, '0');
      const url = `https://data.sec.gov/submissions/CIK${cik10}.json`;
      const r = await client.get({ url, headers: { 'user-agent': o.userAgent } }, ctx);
      if (!r.ok) return r;
      const recent = isRecord(r.data) && isRecord(r.data.filings) ? r.data.filings.recent : undefined;
      if (!isRecord(recent)) return fail('UPSTREAM_ERROR', 'EDGAR returned an unexpected payload', false);
      const acc = asArray(recent.accessionNumber);
      const form = asArray(recent.form);
      const filed = asArray(recent.filingDate);
      const doc = asArray(recent.primaryDocument);
      if (!acc || !form || !filed || !doc) {
        return fail('UPSTREAM_ERROR', 'EDGAR filings are missing expected fields', false);
      }
      const reportDates = asArray(recent.reportDate) ?? [];
      const n = acc.length;
      if (form.length !== n || filed.length !== n || doc.length !== n || (reportDates.length && reportDates.length !== n)) {
        return fail('UPSTREAM_ERROR', 'EDGAR filing arrays have different lengths; refusing to pair them up', false);
      }
      if (n === 0) return fail('EMPTY_SERIES', `EDGAR lists no recent filings for CIK ${q.cik}`, false);
      const cikNum = String(Number(q.cik));
      const filings: Filing[] = [];
      for (let i = 0; i < n; i++) {
        const accessionNumber = String(acc[i]);
        const primaryDocument = String(doc[i]);
        const reportDate = reportDates[i];
        filings.push({
          accessionNumber,
          form: String(form[i]),
          filingDate: String(filed[i]),
          ...(typeof reportDate === 'string' && reportDate ? { reportDate } : {}),
          primaryDocument,
          url: `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accessionNumber.replace(/-/g, '')}/${primaryDocument}`,
        });
      }
      return ok(provenanceFor(filings, 'U.S. SEC EDGAR', url, client.clock.now()));
    },
  };
}
