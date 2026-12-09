# Connector fixtures

| File | Origin |
|---|---|
| `worldbank-gdp-us.json` | **Recorded live** 2026-12-10: `https://api.worldbank.org/v2/country/US/indicator/NY.GDP.MKTP.CD?format=json&per_page=1000` (the exact URL the connector requests; a 5-row recording was replaced because the connector correctly refuses partial pages) |
| `worldbank-error.json` | **Recorded live** 2026-12-10: same endpoint with indicator `NOT.A.CODE`. It answered HTTP 200 with an error body. |
| `imf-ngdp-rpch.json` | **Recorded live** 2026-12-10: `https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH/USA`, trimmed to SDN and USA. The API ignored the country filter and returned 229 countries; values run to 2031 (projections). |
| `oecd-cli-usa-mixed.json` | **Recorded live** 2026-12-10: `https://sdmx.oecd.org/public/rest/data/OECD.SDD.STES,DSD_STES@DF_CLI/USA.M.LI.......?startPeriod=2025-06&dimensionAtObservation=AllDimensions&format=jsondata`. The partial key matched 4 series, interleaved, with unordered periods. |
| `bls-cpi.json` | **Recorded live** 2026-12-10: `https://api.bls.gov/publicAPI/v1/timeseries/data/CUUR0000SA0` (v1, no key), trimmed to 6 points. |
| `bls-invalid-series.json` | **Recorded live** 2026-12-10: v1 with series `NOTASERIES`. It answered `REQUEST_SUCCEEDED` with a message and empty data. |
| `fred-observations.json` | **Constructed** from FRED's documented `series/observations` JSON format (needs an API key). Replace with a recording after a live smoke run. |
| `edgar-submissions.json` | **Constructed** from the documented `data.sec.gov/submissions` format (needs a contact User-Agent). Replace with a recording after a live smoke run. |

Recorded files are untrusted third-party data and are only parsed as JSON.
| `worldbank-gep-usa.json` | **Recorded live** 2026-12-10: `https://api.worldbank.org/v2/country/USA/indicator/NYGDPMKTPKDZ?source=27&format=json&date=2023:2029&per_page=100` (Global Economic Prospects; rows labelled `obs_status: "F"`, `lastupdated` 2026-06-11). |
| `imf-indicators.json` | **Recorded live** 2026-12-10: `https://www.imf.org/external/datamapper/api/v1/indicators`, trimmed to NGDP_RPCH, PCPIPCH, LUR. Gives the WEO edition ("October 2026") and last-modified dates. |
| `openalex-works.json` | **Recorded live** 2026-12-10: `https://api.openalex.org/works?search=small%20business%20survival%20rates&per_page=3&select=id,doi,title,publication_year,abstract_inverted_index,is_retracted,type` (keyless). |

The base-rate data is not a test fixture. It is the official file itself: `src/data/eurostat-bd-size.json`, recorded live 2026-12-10 from the URL in `src/data/sources.json`, unmodified.
| `crossref-work.json` | **Recorded live** 2026-12-10: `https://api.crossref.org/works/10.1111/j.1468-2257.2005.00284.x` (`reference` list removed). |
| `crossref-retracted.json` | **Recorded live** 2026-12-10: `https://api.crossref.org/works/10.1016/S0140-6736(97)11096-0` (Wakefield 1998). `updated-by` holds a Retraction Watch retraction notice. |
| `crossref-preprint.json` | **Recorded live** 2026-12-10: `https://api.crossref.org/works/10.1101/2020.03.22.002386` (bioRxiv, `posted-content`; Crossref has no link to the published version). |
| `crossref-search.json` | **Recorded live** 2026-12-10: `https://api.crossref.org/works?query.bibliographic=A%20Note%20on%20Small%20Business%20Survival%20Rates%20in%20Rural%20Areas&rows=3` (reference lists removed). |
| `openalex-preprint-merged.json` | **Recorded live** 2026-12-10: `https://api.openalex.org/works/doi:10.1101/2020.03.22.002386`. OpenAlex merges the preprint into the Nature version; trimmed to id, doi, title, year, type, is_retracted and locations. |
| `openalex-retracted.json` | **Recorded live** 2026-12-10: `https://api.openalex.org/works/doi:10.1016/S0140-6736(97)11096-0?select=id,doi,title,publication_year,type,is_retracted`. |

