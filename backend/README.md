# Backend – FGTD (V2 E-utilities & Streaming Profiler)

This module is the **computational engine** of FGTD (From GEO to Dataset): a lightweight Flask service wrapping NCBI Entrez E-utilities and streaming `series_matrix.txt.gz` header metadata parsing without browser automation or vector databases.

---

## Main Files

### `scraper.py`
- **NCBI E-utilities pipeline:** Uses `_RateLimitedNCBIClient` across `esearch.fcgi`, `esummary.fcgi`, `elink.fcgi` (`pubmed_pubmed_citedin`), `efetch.fcgi` (`medline`), and `espell.fcgi`.
- **Adaptive rate limiting:**
  - When `FGTD_NCBI_API_KEY` is unset or empty, omits `api_key` from all requests, falls back to `FGTD_NCBI_EMAIL` (or `fgtd.research@example.com`), and enforces `<= 2.8 req/s` via a process-wide sliding window and single Keep-Alive dispatch.
  - When `FGTD_NCBI_API_KEY` is provided (via system environment, `.env`, or UI input), automatically unlocks `<= 9.5 req/s`.
- **16 KB streaming `series_matrix.txt.gz` profiler:** Stops streaming immediately at `!series_matrix_table_begin` to extract disease-agnostic `Assay_Type`, sample media (`Solid Tissue`, `Blood/Bone Marrow`, `Body Fluid/cfDNA`, `Cell Line/Organoid`), `Case / Control / Unclassified` + paired counts, numeric `Age_Info`, and `Has_Raw_Data`.
- **Native `.xlsx` / `.csv` export:** Writes plain text cells with native `openpyxl` cell hyperlinks (`cell.hyperlink`), never `=HYPERLINK(...)` formulas.
- **Lightweight `.env` loader:** Reads optional root `.env` using the Python standard library only (never overrides existing environment variables).

### `app.py`
- Exposes Flask REST endpoints consumed by the React/Electron frontend on `http://127.0.0.1:5000`:

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/api/check_query` | `POST` | Returns exact `series_count`, `total_pages`, and `espell` typo suggestions (`spelling_suggestion`). |
| `/api/search` | `POST` | Runs full E-utilities retrieval, optional eSpell auto-correction, `series_matrix` sniffing, and spreadsheet generation. |
| `/log` | `GET` | Drains queued log messages for the frontend `ProcessingPage` terminal. |

---

## Dependencies (`requirements.txt`)

Only 8 core packages are required:
`flask`, `flask_cors`, `pandas`, `biopython`, `openpyxl`, `werkzeug`, `requests`, `numpy`.

## Running Locally

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate
# Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
python app.py
```
