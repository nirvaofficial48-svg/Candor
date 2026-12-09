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
