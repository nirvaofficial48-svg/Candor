# Data-source terms audit

Every external source must be audited here before it is enabled in the **paid tier**
(plan 03 Global Constraints; `connectorEnabled(c, 'paid')` requires `termsAudited && commercialUseAllowed === true`).
The local tier (the user runs the server for themselves) may use any source.

**Status on 2026-12-10: no source is audited, so none is enabled in the paid tier.** Automated reads of most
official terms pages were refused (HTTP 403 or timeout), and the one page that loaded raises a conflict. A person
has to read each page in a browser and, for commercial use, a legal reviewer should confirm.

| Source | Connector | Terms URL (to read) | Reviewed | Commercial-use finding | Attribution | `termsAudited` / `commercialUseAllowed` |
|---|---|---|---|---|---|---|
| World Bank Indicators API | `worldBank` | https://www.worldbank.org/en/about/legal/terms-of-use-for-datasets (served the general Terms & Conditions) | 2026-12-10, automated read | **Conflict.** The general terms say: "you may not in any event use the APIs to facilitate commercial uses of the Materials, including without limitation reselling them, charging to access them…". The same page says Data Catalog datasets carry "additional specific terms", which were not confirmed. | Required ("proper attribution to The World Bank Group…") | false / unknown |
| IMF DataMapper | `imf` | https://www.imf.org/en/About/copyright-and-terms | not read (HTTP 403 to automated clients) | unknown | unknown | false / unknown |
| OECD SDMX API | `oecd` | https://www.oecd.org/en/about/terms-conditions.html | not read (HTTP 403) | unknown | unknown | false / unknown |
| BLS Public Data API | `bls` | https://www.bls.gov/developers/termsOfService.htm and https://www.bls.gov/opub/copyright-information.htm | not read (HTTP 403) | unknown (U.S. federal data is often public domain, but this is unverified for the API terms) | unknown | false / unknown |
| FRED API | `fred` | https://fred.stlouisfed.org/docs/api/terms_of_use.html | not read (timed out) | unknown. Some FRED series are copyrighted by third parties, so per-series rules may apply. | unknown | false / unknown |
| SEC EDGAR | `edgar` | https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data | not read (HTTP 403) | unknown. Fair access needs a contact User-Agent; the 10 requests/second cap is unverified. | unknown | false / unknown |
| Eurostat (bd_size, base rates) | `tools/baseRate` (curated file) | https://ec.europa.eu/eurostat/about-us/policies/copyright | not read | unknown (not read; believed to allow reuse with attribution, unverified) | unknown | false / unknown |
| OpenAlex (evidence search) | `tools/evidence` | https://openalex.org/ (terms page) | not read | unknown. Keyless use shares a small free daily budget per IP. The API offered to create a key by email; not done (account creation needs the owner's OK). | unknown | false / unknown |
| Crossref REST API (citations) | `tools/citation` | https://www.crossref.org/documentation/retrieve-metadata/rest-api/ | not read | unknown. Metadata is generally offered for reuse, but this is unverified. The "polite pool" asks for a contact email, which is not sent (no owner details in requests). | unknown | false / unknown |

## Access behaviour verified live (2026-12-10)

These are facts about the APIs, not about their terms. Each is covered by a test using a recorded response
(`packages/mcp-server/test/fixtures/`).

- **World Bank:** an invalid indicator answers **HTTP 200** with `[{"message":[…]}]`, and is reported as a failure.
- **IMF DataMapper:** the country path did **not** filter (229 countries came back), so the connector selects the
  country itself. Values run to 2031 with no projection label, so years from the retrieval year onward are
  flagged `projection: true`. The site refused some client names (`node`, `Mozilla…`) with 403. The connector
  sends an honest `candor-mcp/…` User-Agent and never imitates another client.
- **OECD SDMX:** a partly wildcarded key returned **4 series interleaved** with unordered periods. The connector
  refuses to blend them and lists the dimensions to specify. The server also returned intermittent HTTP 500s,
  which are reported as retryable failures.
- **BLS v1:** an invalid series answers `"status":"REQUEST_SUCCEEDED"` with a message and empty data, and is
  reported as `NOT_FOUND`.

## Live smoke run (manual, not CI): 2026-12-10

`pnpm --filter mcp-server exec vitest run --config vitest.live.config.ts`: **7/7 passed**.
- World Bank US GDP: ok, 66 annual points from 1960.
- World Bank invalid indicator: `UPSTREAM_ERROR` "Invalid value".
- IMF NGDP_RPCH USA: ok, projections flagged.
- OECD CLI `USA.M.LI.IX._Z.AA.IX._Z.H`: ok, monthly from 2025-01.
- OECD ambiguous key: failed. This run, OECD answered HTTP 500 before the blending check was reached; the
  refusal itself is covered by the recorded-fixture test.
- BLS CPI-U: ok, monthly.
- BLS invalid series: `NOT_FOUND`.

FRED, BLS v2 and EDGAR were not run live: they need a key or contact.

### Task 5 live checks (2026-12-10)

`-t tools` run: **3/3 passed**.
- Forecast, US GDP growth: IMF WEO (October 2026, published 2026-10-08) gives 2.3 for 2027. World Bank GEP (2026-06-11) gives 2.1. Both returned side by side, not averaged.
- Evidence: OpenAlex search works keyless.
- Base rate: "coffee shop in France", 3-year survival 44.62%, from 31,630 births in 2021; flagged "break in time series" by Eurostat.

Sources tried and not usable without the owner:
- OECD Economic Outlook: HTTP 500 on every query that day.
- BLS business survival tables: HTTP 403 to automated clients.
- Census Business Dynamics Statistics: now needs an API key (H6).

### Task 6 live checks (2026-12-10)

`-t citation` run: **5/5 as expected**.
- Correct DOI: `verified`.
- DOI with a typo: `not_found`.
- Wakefield 1998: `retracted` (Crossref `updated-by`, sourced from Retraction Watch).
- bioRxiv 10.1101/2020.03.22.002386: `preprint_published`, pointing to Nature 10.1038/s41586-020-2286-9 (via OpenAlex).
- Right title with the wrong year: `mismatch`.
