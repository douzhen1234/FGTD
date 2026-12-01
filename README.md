# FGTD — From GEO To Dataset (V2 Headless & Streaming Profiler Fork)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**FGTD** (From GEO To Dataset) is a cross-platform desktop and web application for retrieving, profiling, and analyzing NCBI **GEO DataSets** alongside linked **PubMed** literature.

> **Upstream Attribution & License:**  
> This fork is built upon the original **[SorenKK/FGTD](https://github.com/SorenKK/FGTD)** project created by **Francesco Orilio** and the FGTD authors (**Orilio et al., 2026**), and remains licensed under the **MIT License** (`Copyright (c) 2025 Francesco Orilio`, see [LICENSE](LICENSE)). All credit for the original desktop application architecture, React/Electron UI, Focus Mode, interactive Similarity Map, and workflow design belongs to the upstream authors.

---

## Why This Fork (V2 Architectural Refactor)

While evaluating the upstream v1.0 workflow on large-scale multi-omics cohorts, two practical bottlenecks motivated this V2 refactor:
1. **Browser-scraping fragility & truncation:** Selenium HTML scraping over GEO web pages frequently triggers anti-bot/reCAPTCHA gates and restricts batch retrieval.
2. **Heavyweight local model footprint & formula-wrapped Excel exports:** Requiring `selenium`, `qdrant-client`, and `sentence-transformers` adds multi-gigabyte installation overhead, while `=HYPERLINK(...)` formula strings in exported `.xlsx` sheets evaluate to `NA` when ingested directly by `pandas` or R `readxl`.

This V2 fork replaces browser scraping with a pure **NCBI E-utilities** pipeline and adds a **zero-download streaming sample-header profiler**, preserving the upstream React/Electron experience while keeping backend dependencies minimal and disease-agnostic.

---

## Key Features in V2

### 1. Pure NCBI E-utilities Concurrent Headless Engine
- Replaces `Selenium`, `BeautifulSoup`, `Qdrant`, and `SentenceTransformers` with a direct, thread-safe NCBI E-utilities client chaining `esearch.fcgi` -> `esummary.fcgi` -> `elink.fcgi` (`pubmed_pubmed_citedin`) -> `efetch.fcgi` (`medline`).
- Cuts backend runtime dependencies down to **8 core Python packages** (`flask`, `flask_cors`, `pandas`, `biopython`, `openpyxl`, `werkzeug`, `requests`, `numpy`), running cleanly from source across **Windows, Linux, and macOS**.
- Retains all retrieved GEO Series including those without an associated PMID (setting Citations = 0), and ranks results directly by objective bibliometric and cohort metrics (Citations, Samples, Date).

### 2. Zero-Config Out-of-the-Box & Adaptive Throttling
- **No mandatory login barrier (real contact email recommended for bulk runs):** Both `Email` and `NCBI API Key` are optional in the UI and API. When `FGTD_NCBI_EMAIL` is unset, requests fall back to an RFC 2606 anonymous placeholder (`fgtd.research@example.com`) so researchers can test the app immediately. However, per official NCBI E-utilities policy, supplying your real contact email (`FGTD_NCBI_EMAIL` or UI field) is strongly recommended—especially for large-scale batch retrievals—so NCBI can reach you directly before throttling unusual traffic.
- **Keyless rate-limit safety (`< 2.8 req/s`):** When `FGTD_NCBI_API_KEY` is omitted, the client strips `api_key` completely from all request parameters and enforces a process-wide mutex, a 3-slot `1.25s` sliding window, and serialized HTTP Keep-Alive dispatch (`<= 2.3 req/s` typical, strictly `< 2.8 req/s`) to prevent TLS arrival compression and `HTTP 429` errors. Providing an optional key unlocks `<= 9.5 req/s`.
- **NCBI `espell.fcgi` integration & high-recall filtering:** Automatically detects query typos (e.g., `brest cancer` -> `breast cancer`) in both interactive Query Check and direct search, while removing narrow field filters (`Subset Variables`, `Attribute Name`, `Supplementary Files`) from query construction to avoid false-negative drops.

### 3. Zero-Download 16 KB Streaming `series_matrix.txt.gz` Sample Profiler
- Streams remote GEO `series_matrix.txt.gz` files in **16 KB gzip chunks**, parses only `!Sample_*` header metadata lines, and immediately closes the HTTP socket upon encountering `!series_matrix_table_begin`—never downloading full expression/methylation matrices.
- Performs disease-agnostic metadata extraction across arbitrary clinical and biological cohorts:
  - **`Assay_Type`**: Classifies into `Bulk RNA-seq`, `scRNA-seq`, `Microarray`, `Methylation (27K / 450K / 850K / EPICv2 / WGBS / Array)`, `miRNA-seq`, `ChIP/ATAC-seq`, and `Other`.
  - **Neutral Sample Media**: Detects `Solid Tissue`, `Blood/Bone Marrow`, `Body Fluid/cfDNA`, and `Cell Line/Organoid` from physical sample attributes.
  - **`Sample_Groups`**: Reports generic `Case / Control / Unclassified` sample counts, decodes embedded binary key legends (e.g., `status(0=healthy,1=cancer)`), guards against clinical outcome negations (e.g., `death due to cancer: No`), and detects matched subject pairs (`Paired (N pairs)`).
  - **`Age_Info`**: Reports numeric age sample coverage and `min-max` range across pediatric and adult studies while filtering binary/categorical age artifacts.
  - **`Has_Raw_Data`**: Flags raw sequencing/array files (`IDAT`, `CEL`, `BAM`, `BED`, `FASTQ`, `SRA`, etc.).

### 4. Native Excel Hyperlinks & Cross-Disease Keyless Benchmarks
- Both backend (`openpyxl`) and frontend (`xlsx` / SheetJS) exports write plain-text values (e.g., `GSE37754`, `24136978`) with native cell hyperlinks (`cell.hyperlink` / `cell.l.Target`), ensuring seamless downstream loading in `pandas.read_excel()` and R `readxl::read_excel()`.

#### Verified Keyless (`FGTD_NCBI_API_KEY=""`, `email=""`) End-to-End Benchmarks

| Validation Suite | Scope & Filters | Retrieved Series | Elapsed Time | Key Observed Outcomes |
| :--- | :--- | :---: | :---: | :--- |
| **Protocol & Throttling** | 8 concurrent `esearch` calls (keyless) | — | 6.43 s | Effective rate `1.09 req/s` (`<= 2.8 req/s`), `0` `api_key` params, `0` `HTTP 429` |
| **LUAD Transcriptomics + UI** | `lung adenocarcinoma`, *Homo sapiens*, HTS | 734 | 87.13 s | `Bulk RNA-seq` (567), `scRNA-seq` (84), `ChIP/ATAC-seq` (65), `WGBS/850K` (11), `miRNA-seq` (7); all 4 media tags; Chrome UI zero console errors |
| **BRCA Methylation** | `breast cancer`, *Homo sapiens*, 4 Methylation filters | 394 | 56.30 s | `GSE37754`: `450K`, `70/72 (30-93y)`, `Case: 62, Control: 10, Paired (7 pairs) [Solid Tissue]`; `GSE32393`: `27K`, `137/137 (19.4-89.7y)`, `Case: 114, Control: 23 [Solid Tissue]` |
| **Paper Benchmark (2010–2020)** | `("breast neoplasms"[MeSH Terms] OR breast cancer[All Fields])`, *Homo sapiens*, HTS, `2010/01/01:2020/12/31` | 1,053 | 128.75 s | `100.0%` completeness on core columns (`Title`, `GSE`, `Assay_Type`, `Age_Info`, `Sample_Groups`, `Citations`, `Samples`, `Date`, `Organisms`); `99.9%` `GPL/Platform`; `96.4%` `Supplementary Files`; `85.4%` `PMID` |

---

## Running from Source

### Prerequisites
- **Python 3.10+** (verified on Python 3.10–3.14)
- **Node.js 18+** & **npm**

### 1. Optional Environment Configuration
You can run FGTD immediately with zero configuration. For large-scale batch queries (or to unlock `<= 9.5 req/s` NCBI throughput), copy `.env.example` to `.env` in the repository root (never committed) or export environment variables directly to configure your real contact email and optional API key:

```bash
cp .env.example .env
# Edit .env to set FGTD_NCBI_EMAIL (recommended per NCBI policy) and optional FGTD_NCBI_API_KEY
```

### 2. Backend Setup
```bash
cd backend
python -m venv .venv

# Windows:
.venv\Scripts\activate
# Linux / macOS:
source .venv/bin/activate

pip install -r requirements.txt
```

### 3. Frontend & Electron Desktop Setup
From the repository root:
```bash
npm install
cd frontend
npm install
cd ..
```

### 4. Launch the Application
- **All platforms (development desktop mode — launches React + Electron + Flask):**
  ```bash
  npm start
  ```
- **Windows shortcut:** Double-click or run `start-dev.cmd`.
- **Headless API server only (optional, port `5000`):**
  ```bash
  cd backend
  python app.py
  ```

---

## Project Structure

```text
FGTD/
├── main.js                   # Electron main process & cross-platform Python backend launcher
├── preload.js                # Electron IPC bridge
├── start-dev.cmd             # Windows development launcher
├── .env.example              # Optional NCBI credentials template
├── backend/
│   ├── app.py                # Flask REST API (/api/check_query, /api/search, /log)
│   ├── scraper.py            # NCBI E-utilities client, espell check, 16KB stream profiler & Excel export
│   ├── requirements.txt      # 8 core Python packages
│   └── README.md             # Backend architecture & endpoint documentation
├── frontend/
│   ├── src/components/
│   │   ├── SearchForm.js         # Disease-neutral query builder, eSpell tip & optional credential inputs
│   │   ├── ProcessingPage.js     # Real-time backend log streaming
│   │   ├── SearchResultsPage.js  # Objective-metric sorting, omics badges & native Excel export
│   │   └── Analysis.js           # Interactive filtering, SVG charts & Jaccard similarity network
│   └── package.json
└── docs/                     # MeSH guide and reference term list
```

---

## Acknowledgements & AI Assistance

- **Upstream Project:** Built on **[SorenKK/FGTD](https://github.com/SorenKK/FGTD)** by Francesco Orilio et al. (2026) under the [MIT License](LICENSE).
- **NCBI Resources:** Powered by NCBI Entrez E-utilities (`esearch`, `esummary`, `elink`, `efetch`, `espell`) and GEO FTP `series_matrix` headers.
- **AI Assistance:** Gemini Hydrogen and Neno were used to assist with code refactoring, architectural optimization, and documentation in this fork.

---

## How to Cite

This repository is an engineering refactoring fork derived from the upstream **FGTD** project. If you use this software in scientific research, please cite the original FGTD paper (**DOI:** `10.21203/rs.3.rs-11430565/v1`) and consult the upstream citation section for the latest bibliographic metadata upon journal publication:

- Upstream citation guide: **[https://github.com/SorenKK/FGTD#how-to-cite](https://github.com/SorenKK/FGTD#how-to-cite)**
- Machine-readable citation metadata: [CITATION.cff](CITATION.cff)

