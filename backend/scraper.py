import json
import logging
import math
import os
import random
import re
import string
import sys
import threading
import time
import xml.etree.ElementTree as ET
import zlib
from collections import deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import StringIO

import numpy as np
import pandas as pd
import requests
from Bio import Entrez, Medline
from openpyxl import load_workbook
from openpyxl.styles import Font

# Windows console encoding guard: prevent UnicodeEncodeError on cp936/cp1252 consoles
for _stream in (sys.stdout, sys.stderr):
    try:
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)],
)

def _load_root_dotenv():
    """Load optional .env from repo root using stdlib only; never overrides existing env vars."""
    root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    env_path = os.path.join(root_dir, ".env")
    if not os.path.isfile(env_path):
        return
    try:
        with open(env_path, "r", encoding="utf-8") as fh:
            for raw_line in fh:
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                key, val = line.split("=", 1)
                key = key.strip()
                val = val.strip()
                if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                    val = val[1:-1]
                if key and val and not os.environ.get(key):
                    os.environ[key] = val
    except Exception:
        pass


_load_root_dotenv()

EUTILS_BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"
DEFAULT_NCBI_EMAIL = (os.environ.get("FGTD_NCBI_EMAIL") or "fgtd.research@example.com").strip()
CACHE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".cache")
MATRIX_CACHE_PATH = os.path.join(CACHE_DIR, "series_matrix_cache_v3.json")
_CACHE_LOCK = threading.Lock()
_FTP_RATE_LOCK = threading.Lock()
_FTP_LAST_TS = 0.0
_NOKEY_RATE_LOCK = threading.Lock()
_NOKEY_WINDOW = deque(maxlen=3)
_NOKEY_LAST_TS = 0.0
_NOKEY_COOLDOWN_UNTIL = 0.0

# Core objective columns that must never be dropped by remove_empty_columns
CORE_COLUMNS = [
    "PMID",
    "Title",
    "GSE",
    "Assay_Type",
    "Has_Raw_Data",
    "Age_Info",
    "Sample_Groups",
    "Citations",
    "Samples",
    "Date",
    "GPL",
    "Platform",
    "Supplementary Files",
    "Organisms",
    "Study_Type_Extracted",
    "Summary",
    "Series Matrix Link",
    "SOFT formatted family file(s) Link",
    "MINiML formatted family file(s) Link",
    "BioProject link",
    "Geo2R",
    "Other link and GDV",
    "SRA Run Selector",
]

RAW_DATA_TOKENS = {"IDAT", "CEL", "BAM", "BED", "FASTQ", "SRA", "FAST5", "POD5", "FQ"}

# Priority order for methylation GPL arrays when choosing matrix files on multi-platform GSEs
METHYLATION_GPL_PRIORITY = {
    "33022": 0,  # EPIC v2
    "21145": 1,  # EPIC
    "23976": 2,  # EPIC / 850K
    "29753": 3,  # EPIC + custom
    "32949": 4,  # EPIC custom
    "13534": 5,  # 450K
    "16304": 6,  # 450K
    "18809": 7,  # 450K extended
    "8490": 8,   # 27K
}


def get_resource_path(relative_path):
    if getattr(sys, "frozen", False):
        application_path = sys._MEIPASS
    else:
        application_path = os.path.dirname(os.path.abspath(__file__))
    return os.path.join(application_path, relative_path)


def geo_ftp_folder(gse):
    """GEO FTP directory rule: last 3 digits replaced by 'nnn'."""
    return gse[:-3] + "nnn" if len(gse) > 6 else "GSEnnn"


def _resolve_api_key(api_key=None):
    return (api_key or os.environ.get("FGTD_NCBI_API_KEY") or "").strip() or None


def _resolve_email(email=None):
    val = str(email or "").strip()
    return val if val else DEFAULT_NCBI_EMAIL


class _RateLimitedNCBIClient:
    """Thread-safe NCBI E-utilities client with adaptive rate limiting and exponential backoff.
    - Without API key: capped at <= 2.8 req/s using a process-wide sliding window and single
      Keep-Alive session to prevent TLS/proxy arrival compression and HTTP 429 bursts, while
      completely omitting the api_key parameter.
    - With API key: unlocked up to <= 9.5 req/s across concurrent worker threads.
    """

    def __init__(self, email=None, api_key=None, timeout=45):
        self.email = _resolve_email(email)
        self.api_key = _resolve_api_key(api_key)
        self.timeout = timeout
        self.min_interval = (1.0 / 9.4) if self.api_key else 0.43
        self._lock = threading.Lock()
        self._last_request_ts = 0.0
        self._local = threading.local()
        self._shared_session = self._new_session()

    def _new_session(self):
        sess = requests.Session()
        sess.headers.update({"User-Agent": f"FGTD-EUtils/2.2 ({self.email})"})
        return sess

    def _reset_session(self):
        if not self.api_key:
            with _NOKEY_RATE_LOCK:
                try:
                    self._shared_session.close()
                except Exception:
                    pass
                self._shared_session = self._new_session()
        else:
            sess = getattr(self._local, "session", None)
            if sess is not None:
                try:
                    sess.close()
                except Exception:
                    pass
            self._local.session = self._new_session()

    def _get_session(self):
        if not self.api_key:
            return self._shared_session
        sess = getattr(self._local, "session", None)
        if sess is None:
            sess = self._new_session()
            self._local.session = sess
        return sess

    def _wait_slot(self):
        if self.api_key:
            with self._lock:
                now = time.monotonic()
                wait = self.min_interval - (now - self._last_request_ts)
                if wait > 0:
                    time.sleep(wait)
                self._last_request_ts = time.monotonic()
            return

        global _NOKEY_LAST_TS
        with _NOKEY_RATE_LOCK:
            now = time.monotonic()
            wait_gap = self.min_interval - (now - _NOKEY_LAST_TS)
            wait_cool = _NOKEY_COOLDOWN_UNTIL - now
            wait_win = (1.25 - (now - _NOKEY_WINDOW[0])) if len(_NOKEY_WINDOW) == 3 else 0.0
            wait = max(wait_gap, wait_cool, wait_win, 0.0)
            if wait > 0:
                time.sleep(wait)
            ts = time.monotonic()
            _NOKEY_LAST_TS = ts
            _NOKEY_WINDOW.append(ts)

    def _dispatch_once(self, sess, url, method, params, data, base_params):
        if method.upper() == "POST":
            if isinstance(data, list):
                payload = [(k, v) for (k, v) in data if not (k == "api_key" and not v)]
                for k, v in base_params.items():
                    payload.append((k, v))
            else:
                payload = dict(base_params)
                if data:
                    for k, v in data.items():
                        if k == "api_key" and not v:
                            continue
                        payload[k] = v
            return sess.post(url, params=params, data=payload, timeout=self.timeout)

        q_params = dict(base_params)
        if params:
            for k, v in params.items():
                if k == "api_key" and not v:
                    continue
                q_params[k] = v
        return sess.get(url, params=q_params, timeout=self.timeout)

    def request(self, endpoint, method="GET", params=None, data=None, max_retries=4):
        global _NOKEY_LAST_TS, _NOKEY_COOLDOWN_UNTIL
        url = f"{EUTILS_BASE}/{endpoint}"
        base_params = {"tool": "FGTD", "email": self.email}
        if self.api_key:
            base_params["api_key"] = self.api_key

        last_err = None
        for attempt in range(max_retries):
            try:
                if self.api_key:
                    self._wait_slot()
                    sess = self._get_session()
                    resp = self._dispatch_once(sess, url, method, params, data, base_params)
                else:
                    # Serialize no-key HTTP dispatch inside global lock to keep Keep-Alive
                    # server arrival spacing strictly <= 2.3 req/s without TCP/TLS jitter bursts.
                    with _NOKEY_RATE_LOCK:
                        now = time.monotonic()
                        wait_gap = self.min_interval - (now - _NOKEY_LAST_TS)
                        wait_cool = _NOKEY_COOLDOWN_UNTIL - now
                        wait_win = (1.25 - (now - _NOKEY_WINDOW[0])) if len(_NOKEY_WINDOW) == 3 else 0.0
                        wait = max(wait_gap, wait_cool, wait_win, 0.0)
                        if wait > 0:
                            time.sleep(wait)
                        _NOKEY_WINDOW.append(time.monotonic())
                        sess = self._get_session()
                        resp = self._dispatch_once(sess, url, method, params, data, base_params)
                        _NOKEY_LAST_TS = time.monotonic()

                if resp.status_code in (429, 500, 502, 503, 504):
                    backoff = min(8.0, (1.6 ** attempt) + random.uniform(0.3, 0.7))
                    if not self.api_key:
                        with _NOKEY_RATE_LOCK:
                            _NOKEY_COOLDOWN_UNTIL = max(_NOKEY_COOLDOWN_UNTIL, time.monotonic() + backoff)
                    self._reset_session()
                    logging.warning(
                        f"NCBI HTTP {resp.status_code} on {endpoint}, retrying in {backoff:.2f}s (attempt {attempt + 1}/{max_retries})"
                    )
                    time.sleep(backoff)
                    last_err = requests.HTTPError(f"HTTP {resp.status_code}", response=resp)
                    continue

                resp.raise_for_status()
                return resp
            except requests.RequestException as exc:
                last_err = exc
                self._reset_session()
                if attempt < max_retries - 1:
                    backoff = min(8.0, (1.5 ** attempt) + random.uniform(0.2, 0.6))
                    logging.warning(
                        f"NCBI request error on {endpoint}: {exc}, retrying in {backoff:.2f}s (attempt {attempt + 1}/{max_retries})"
                    )
                    time.sleep(backoff)
        raise RuntimeError(f"NCBI E-utilities request failed for {endpoint}: {last_err}")


def _build_query_with_filters(query, filters=None):
    """Normalize user query for db='gds' Series search, retaining Organism, broad Study Type,
    and optional publication date window filters."""
    term = (query or "").strip()
    if not term:
        return ""

    if isinstance(filters, dict) and filters:
        organisms = filters.get("organism") or []
        if isinstance(organisms, str):
            organisms = [o.strip() for o in organisms.split(",") if o.strip()]
        if len(organisms) == 1:
            term = f'({term}) AND "{organisms[0]}"[Organism]'
        elif len(organisms) > 1:
            org_expr = " OR ".join(f'"{o}"[Organism]' for o in organisms)
            term = f"({term}) AND ({org_expr})"

        study_types = filters.get("study_type") or filters.get("study_types") or []
        if isinstance(study_types, dict):
            study_types = [k for k, v in study_types.items() if v]
        elif isinstance(study_types, str):
            study_types = [s.strip() for s in study_types.split(",") if s.strip()]
        if study_types:
            st_expr = " OR ".join(f'"{st}"[Filter]' for st in study_types)
            term = f"({term}) AND ({st_expr})"

        date_range = filters.get("date_range")
        start_d, end_d = None, None
        if isinstance(date_range, (list, tuple)) and len(date_range) == 2:
            start_d, end_d = str(date_range[0] or "").strip(), str(date_range[1] or "").strip()
        elif isinstance(date_range, dict):
            start_d = str(date_range.get("start") or "").strip()
            end_d = str(date_range.get("end") or "").strip()
        if start_d and end_d:
            term = f'({term}) AND ("{start_d}"[PDAT] : "{end_d}"[PDAT])'

    lowered = term.lower()
    has_gse_filter = (
        '"gse"[filter]' in lowered
        or "gse[filter]" in lowered
        or "[etyp]" in lowered
        or bool(re.search(r"\b(gpl|gsm|gds)\d+\b", lowered))
    )
    if not has_gse_filter:
        term = f'({term}) AND "gse"[Filter]'

    return term


def _extract_core_query_text(query):
    """Best-effort extraction of user raw search text from a constructed GEO query string."""
    s = (query or "").strip()
    if not s:
        return ""
    s = re.sub(r'\s+AND\s+"gse"\[Filter\]', "", s, flags=re.I)
    s = re.sub(r'\s+AND\s+\([^()]*\[Organism\][^()]*\)', "", s, flags=re.I)
    s = re.sub(r'\s+AND\s+"[^"]+"\[Organism\]', "", s, flags=re.I)
    s = re.sub(r'\s+AND\s+\([^()]*\[Filter\][^()]*\)', "", s, flags=re.I)
    s = re.sub(r'\s+AND\s+\([^()]*\[PDAT\][^()]*\)', "", s, flags=re.I)
    return s.strip()


def check_spelling_ncbi(raw_query, email=None, api_key=None, client=None):
    """Query NCBI espell.fcgi (db='gds') to detect typo corrections while preserving
    uppercase boolean operators (AND/OR/NOT)."""
    q = (raw_query or "").strip()
    no_op = {"has_correction": False, "original": q, "corrected": q}
    if not q:
        return no_op
    # Skip exact accessions, quoted phrases, or explicit field-tagged queries
    if re.match(r"^(?:GSE|GPL|GSM|GDS)\d+$", q, re.I) or '"' in q or "[" in q:
        return no_op

    try:
        cli = client or _RateLimitedNCBIClient(email=email, api_key=api_key)
        resp = cli.request("espell.fcgi", method="GET", params={"db": "gds", "term": q})
        root = ET.fromstring(resp.text)

        spelled_node = root.find("SpelledQuery")
        corrected = ""
        if spelled_node is not None and len(list(spelled_node)) > 0:
            parts = []
            for child in spelled_node:
                if child.text:
                    parts.append(child.text)
            corrected = "".join(parts).strip()

        if not corrected:
            corr_node = root.find("CorrectedQuery")
            if corr_node is not None and corr_node.text:
                corrected = corr_node.text.strip()

        if corrected and corrected.lower() != q.lower():
            return {"has_correction": True, "original": q, "corrected": corrected}
        return no_op
    except Exception as exc:
        logging.warning(f"NCBI espell check failed for '{q}': {exc}")
        return no_op


def check_query_with_spelling(query, filters=None, api_key=None, raw_query=None):
    """Check query match count and return NCBI espell suggestion (if any)."""
    full_term = _build_query_with_filters(query, filters=filters)
    if not full_term:
        return {
            "total_pages": 0,
            "series_count": 0,
            "spelling_suggestion": {"has_correction": False, "original": "", "corrected": ""},
        }

    client = _RateLimitedNCBIClient(api_key=api_key)
    resp = client.request(
        "esearch.fcgi",
        method="GET",
        params={"db": "gds", "term": full_term, "retmax": 0, "retmode": "json"},
    )
    series_count = int(resp.json().get("esearchresult", {}).get("count", 0))
    total_pages = math.ceil(series_count / 20) if series_count > 0 else 0

    core_text = (raw_query or "").strip() or _extract_core_query_text(query)
    spell_info = check_spelling_ncbi(core_text, client=client)
    if spell_info["has_correction"]:
        corrected_full = full_term.replace(core_text, spell_info["corrected"], 1) if core_text in full_term else _build_query_with_filters(spell_info["corrected"], filters=filters)
        try:
            r2 = client.request(
                "esearch.fcgi",
                method="GET",
                params={"db": "gds", "term": corrected_full, "retmax": 0, "retmode": "json"},
            )
            spell_info["corrected_count"] = int(r2.json().get("esearchresult", {}).get("count", 0))
        except Exception:
            pass

    logging.info(f"E-utilities check_query: series_count={series_count}, total_pages={total_pages}, spell={spell_info['has_correction']}")
    return {
        "total_pages": total_pages,
        "series_count": series_count,
        "spelling_suggestion": spell_info,
    }


def search_total_pages_and_series_count(query, driver=None, filters=None, api_key=None):
    """Backward-compatible wrapper returning (total_pages, series_count)."""
    res = check_query_with_spelling(query, filters=filters, api_key=api_key)
    return res["total_pages"], res["series_count"]


def _esearch_all_gds_ids(client, term, max_results=None):
    """Fetch complete list of matching GDS UIDs via esearch pagination."""
    page_size = 5000 if max_results is None else min(5000, max_results)
    resp = client.request(
        "esearch.fcgi",
        method="GET",
        params={"db": "gds", "term": term, "retstart": 0, "retmax": page_size, "retmode": "json"},
    )
    esearch = resp.json().get("esearchresult", {})
    total_count = int(esearch.get("count", 0))
    all_ids = list(esearch.get("idlist", []))

    target_total = total_count if max_results is None else min(total_count, max_results)
    while len(all_ids) < target_total:
        retstart = len(all_ids)
        batch_max = min(5000, target_total - len(all_ids))
        r = client.request(
            "esearch.fcgi",
            method="GET",
            params={"db": "gds", "term": term, "retstart": retstart, "retmax": batch_max, "retmode": "json"},
        )
        chunk = r.json().get("esearchresult", {}).get("idlist", [])
        if not chunk:
            break
        all_ids.extend(chunk)

    logging.info(f"E-utilities esearch retrieved {len(all_ids)}/{total_count} GDS UIDs")
    return all_ids, total_count


def _esummary_gds_records(client, uids, batch_size=200):
    """Batch fetch db='gds' esummary JSON records using POST to avoid URI length limits."""
    records = []
    for i in range(0, len(uids), batch_size):
        chunk = uids[i : i + batch_size]
        resp = client.request(
            "esummary.fcgi",
            method="POST",
            data={"db": "gds", "id": ",".join(chunk), "retmode": "json"},
        )
        result = resp.json().get("result", {})
        for uid in chunk:
            rec = result.get(str(uid))
            if isinstance(rec, dict):
                records.append(rec)
    return records


def _parse_gpl_tokens(raw_gpl):
    if not raw_gpl:
        return []
    tokens = []
    for part in re.split(r"[;,\s]+", str(raw_gpl).strip()):
        part = part.strip().upper()
        if not part:
            continue
        num = part[3:] if part.startswith("GPL") else part
        if num.isdigit():
            tokens.append(num)
    return list(dict.fromkeys(tokens))


def _resolve_gpl_titles(client, gpl_nums):
    """Resolve numeric GPL IDs (e.g. '13534') to platform titles via db='gds' esummary."""
    gpl_map = {}
    if not gpl_nums:
        return gpl_map

    uid_to_num = {}
    for num in gpl_nums:
        try:
            n_val = int(num)
            if n_val < 100_000_000:
                uid_to_num[f"1{n_val:08d}"] = num
        except ValueError:
            pass

    uid_list = list(uid_to_num.keys())
    if uid_list:
        recs = _esummary_gds_records(client, uid_list, batch_size=200)
        for rec in recs:
            acc = str(rec.get("accession", "")).upper()
            title = str(rec.get("title", "")).strip()
            uid = str(rec.get("uid", ""))
            num = uid_to_num.get(uid) or (acc[3:] if acc.startswith("GPL") else None)
            if num and title and acc.startswith("GPL"):
                gpl_map[num] = title

    missing = [n for n in gpl_nums if n not in gpl_map]
    for num in missing:
        try:
            r = client.request(
                "esearch.fcgi",
                method="GET",
                params={"db": "gds", "term": f"GPL{num}[Accession]", "retmax": 1, "retmode": "json"},
            )
            ids = r.json().get("esearchresult", {}).get("idlist", [])
            if ids:
                recs = _esummary_gds_records(client, ids[:1], batch_size=1)
                if recs and recs[0].get("title"):
                    gpl_map[num] = str(recs[0]["title"]).strip()
        except Exception as exc:
            logging.debug(f"Could not resolve GPL{num} title: {exc}")

    return gpl_map


def _fetch_elink_citedin_batch(client, pmid_chunk, max_retries=3):
    """Query pubmed_pubmed_citedin for a list of PMIDs; returns dict[pmid -> set[citing_pmid]]."""
    payload = [("dbfrom", "pubmed"), ("linkname", "pubmed_pubmed_citedin"), ("retmode", "json")]
    for p in pmid_chunk:
        payload.append(("id", str(p)))

    resp = client.request("elink.fcgi", method="POST", data=payload, max_retries=max_retries)
    data = resp.json()
    out = {str(p): set() for p in pmid_chunk}
    for linkset in data.get("linksets", []):
        ids = linkset.get("ids", [])
        if not ids:
            continue
        pmid = str(ids[0])
        cited = set()
        for lsdb in linkset.get("linksetdbs", []):
            if lsdb.get("linkname") == "pubmed_pubmed_citedin":
                cited.update(str(x) for x in lsdb.get("links", []))
                break
        out[pmid] = cited
    return out


def _fetch_all_citations(client, pmids):
    """Fetch pubmed_pubmed_citedin sets with small batches and bisection fallback to prevent
    large-payload SSL EOF cascades."""
    cited_map = {}
    if not pmids:
        return cited_map

    batch_size = 20
    chunks = [pmids[i : i + batch_size] for i in range(0, len(pmids), batch_size)]
    logging.info(f"Fetching citations via NCBI elink for {len(pmids)} unique PMIDs ({len(chunks)} batches)...")

    def _fetch_with_bisect(chunk):
        try:
            return _fetch_elink_citedin_batch(client, chunk, max_retries=2)
        except Exception as exc:
            if len(chunk) <= 1:
                p = chunk[0] if chunk else ""
                logging.warning(f"Single elink failed for PMID {p}: {exc}")
                return {str(p): set()} if p else {}
            mid = len(chunk) // 2
            logging.warning(
                f"Batch elink failed for {len(chunk)} PMIDs ({exc}); bisecting into {mid}+{len(chunk) - mid}"
            )
            res = {}
            res.update(_fetch_with_bisect(chunk[:mid]))
            res.update(_fetch_with_bisect(chunk[mid:]))
            return res

    max_workers = 3 if client.api_key else 1
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = [executor.submit(_fetch_with_bisect, ch) for ch in chunks]
        for fut in as_completed(futures):
            cited_map.update(fut.result())

    return cited_map


def normalize_mesh_heading(heading):
    """Strip qualifiers and major-topic '*' from a Medline MH heading."""
    return heading.split("/")[0].lstrip("*").strip()


def _fetch_medline_batch(client, pmids):
    """Batch fetch PubMed Medline records (TI, AB, MH) via efetch."""
    medline_map = {}
    if not pmids:
        return medline_map

    batch_size = 150
    for i in range(0, len(pmids), batch_size):
        chunk = pmids[i : i + batch_size]
        try:
            resp = client.request(
                "efetch.fcgi",
                method="POST",
                data={"db": "pubmed", "id": ",".join(chunk), "rettype": "medline", "retmode": "text"},
            )
            for rec in Medline.parse(StringIO(resp.text)):
                pmid = str(rec.get("PMID", "")).strip()
                if not pmid:
                    continue
                mesh_list = list(
                    dict.fromkeys(
                        normalize_mesh_heading(m)
                        for m in rec.get("MH", [])
                        if normalize_mesh_heading(m)
                    )
                )
                medline_map[pmid] = {
                    "title": str(rec.get("TI", "")).strip(),
                    "abstract": str(rec.get("AB", "")).strip(),
                    "mesh": mesh_list,
                }
        except Exception as exc:
            logging.warning(f"Medline batch efetch failed for chunk starting {chunk[0]}: {exc}")

    return medline_map


def _normalize_pdat(pdat_raw):
    """Convert NCBI pdat ('YYYY/MM/DD', 'YYYY/MM', 'YYYY') into ISO 'YYYY-MM-DD'."""
    s = str(pdat_raw or "").strip()
    if not s:
        return ""
    m = re.match(r"^(\d{4})(?:[/-](\d{1,2}))?(?:[/-](\d{1,2}))?", s)
    if not m:
        return s
    year = m.group(1)
    month = f"{int(m.group(2)):02d}" if m.group(2) else "01"
    day = f"{int(m.group(3)):02d}" if m.group(3) else "01"
    return f"{year}-{month}-{day}"


def _format_supp_files(raw_supp):
    s = str(raw_supp or "").strip()
    if not s:
        return "None"
    parts = [p.strip() for p in re.split(r"[,;]+", s) if p.strip()]
    return ", ".join(dict.fromkeys(parts)) if parts else "None"


def classify_assay_type(gpl_nums, platform_desc, study_type, title="", summary=""):
    """Classify any GEO Series assay platform into disease-agnostic pan-omics categories:
    Bulk RNA-seq, scRNA-seq, Microarray, Methylation (27K/450K/850K/EPICv2/WGBS/Array),
    miRNA-seq, ChIP/ATAC-seq, or Other."""
    st_lower = (study_type or "").lower()
    plat_lower = (platform_desc or "").lower()
    title_lower = (title or "").lower()
    summary_lower = (summary or "").lower()
    gpl_set = set(gpl_nums or [])
    meta_ctx = f"{title_lower} {plat_lower}"
    seq_ctx = f"{title_lower} {plat_lower} {summary_lower}"

    # 1. Methylation (Array generations & bisulfite sequencing)
    is_meth_study = "methylation" in st_lower or bool(
        gpl_set & {"33022", "21145", "23976", "29753", "32949", "13534", "16304", "18809", "8490"}
    )
    if is_meth_study or re.search(r"\b(wgbs|rrbs|em-?seq|whole[- ]genome bisulfite)\b", meta_ctx):
        if "33022" in gpl_set or any(
            k in plat_lower for k in ("epic version 2", "epic v2", "methylationepic v2", "935k")
        ):
            return "Methylation (EPICv2)"
        if gpl_set & {"21145", "23976", "29753", "32949"} or (
            any(k in plat_lower for k in ("methylationepic", "humanmethylation850", "850k"))
            and "version 2" not in plat_lower
            and "epic v2" not in plat_lower
        ):
            return "Methylation (850K)"
        if gpl_set & {"13534", "16304", "18809"} or any(
            k in plat_lower for k in ("humanmethylation450", "450k")
        ):
            return "Methylation (450K)"
        if "8490" in gpl_set or any(k in plat_lower for k in ("humanmethylation27", "27k")):
            return "Methylation (27K)"
        if "high throughput sequencing" in st_lower or re.search(
            r"\b(wgbs|rrbs|bisulfite|medip-?seq|em-?seq)\b", seq_ctx
        ):
            return "Methylation (WGBS)"
        return "Methylation (Array)"

    is_hts = "high throughput sequencing" in st_lower or any(
        k in plat_lower for k in ("hiseq", "novaseq", "nextseq", "miseq", "bgiseq", "dnbseq", "illumina genome analyzer", "ion torrent", "pacbio", "nanopore")
    )
    is_array_study = any(
        k in st_lower for k in ("by array", "by genome tiling array", "by snp array")
    ) and "high throughput sequencing" not in st_lower

    # 2. ChIP/ATAC-seq (chromatin accessibility / TF binding by sequencing)
    has_chromatin_sig = bool(
        re.search(r"\b(chip-?seq|atac-?seq|scatac-?seq|cut&run|cut&tag|dnase-?seq|mnase-?seq|faire-?seq)\b", meta_ctx)
    )
    if (
        "genome binding/occupancy profiling by high throughput sequencing" in st_lower
        or (not is_array_study and has_chromatin_sig)
    ):
        # Guard against multi-modal studies whose primary title/assay is scRNA-seq
        if not re.search(r"\b(scrna-?seq|single[- ]cell rna)\b", title_lower):
            return "ChIP/ATAC-seq"

    # 3. miRNA-seq (small RNA / microRNA sequencing)
    if not is_array_study and (
        ("non-coding rna profiling by high throughput sequencing" in st_lower and re.search(r"\b(mirna|microrna|small\s*rna)\b", seq_ctx))
        or re.search(r"\b(mirna-?seq|microrna-?seq|small\s*rna-?seq)\b", meta_ctx)
    ):
        return "miRNA-seq"

    # 4. scRNA-seq (single-cell / single-nucleus transcriptomics)
    has_scrna_sig = bool(
        re.search(
            r"\b(scrna-?seq|snrna-?seq|single[- ]cell\s+(?:rna|transcriptom\w*|sequenc\w*)|single[- ]nucleus\s+(?:rna|transcriptom\w*)|10x\s+genomics|chromium\s+single|drop-?seq|smart-?seq\d*|cel-?seq\d*|indrop|cite-?seq)\b",
            seq_ctx,
        )
    )
    is_explicit_bulk = bool(re.search(r"\bbulk\s+rna-?seq\b", title_lower))
    if not is_array_study and not is_explicit_bulk and has_scrna_sig:
        if "genome binding/occupancy" not in st_lower or "expression profiling" in st_lower:
            return "scRNA-seq"

    # 5. Bulk RNA-seq
    if not is_array_study and (
        "expression profiling by high throughput sequencing" in st_lower
        or "non-coding rna profiling by high throughput sequencing" in st_lower
        or (is_hts and re.search(r"\b(rna-?seq|transcriptom\w*|mrna-?seq|total\s+rna)\b", meta_ctx))
    ):
        return "Bulk RNA-seq"

    # 6. Microarray (expression, ncRNA, SNP, tiling arrays)
    if is_array_study or any(
        k in plat_lower for k in ("affymetrix", "agilent", "beadchip", "humanht-", "clariom", "genechip", "sureprint", "microarray")
    ):
        return "Microarray"

    return "Other"


def detect_has_raw_data(supp_files_str):
    """Return 'Yes' if Supplementary Files contains raw data tokens (IDAT, CEL, BAM, BED, FASTQ, etc.)."""
    if not supp_files_str or supp_files_str == "None":
        return "No"
    tokens = {tok.strip().upper() for tok in re.split(r"[,;\s]+", supp_files_str) if tok.strip()}
    return "Yes" if (tokens & RAW_DATA_TOKENS) else "No"


# ---------------------------------------------------------------------------
# Streaming series_matrix.txt.gz header sniffing & clinical metadata parsing
# ---------------------------------------------------------------------------

def _load_matrix_cache():
    with _CACHE_LOCK:
        if not os.path.exists(MATRIX_CACHE_PATH):
            return {}
        try:
            with open(MATRIX_CACHE_PATH, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}


def _save_matrix_cache(cache_dict):
    with _CACHE_LOCK:
        try:
            os.makedirs(CACHE_DIR, exist_ok=True)
            tmp_path = MATRIX_CACHE_PATH + ".tmp"
            with open(tmp_path, "w", encoding="utf-8") as fh:
                json.dump(cache_dict, fh, ensure_ascii=False)
            os.replace(tmp_path, MATRIX_CACHE_PATH)
        except Exception as exc:
            logging.warning(f"Failed to persist series_matrix cache: {exc}")


def _ftp_wait_slot(min_interval=0.18):
    global _FTP_LAST_TS
    with _FTP_RATE_LOCK:
        now = time.monotonic()
        wait = min_interval - (now - _FTP_LAST_TS)
        if wait > 0:
            time.sleep(wait)
        _FTP_LAST_TS = time.monotonic()


def _stream_sniff_matrix_url(session, url, max_retries=3):
    """Stream series_matrix.txt.gz and stop immediately upon hitting !series_matrix_table_begin.
    Retries transient FTP HTTPS throttling/timeouts while skipping true HTTP 404s."""
    for attempt in range(max_retries):
        _ftp_wait_slot()
        try:
            resp = session.get(url, stream=True, timeout=(10, 20))
            if resp.status_code == 404:
                resp.close()
                return None
            if resp.status_code in (429, 500, 502, 503, 504):
                resp.close()
                if attempt < max_retries - 1:
                    time.sleep(1.0 + attempt * 1.0 + random.uniform(0.1, 0.5))
                    continue
                return None
            if resp.status_code != 200:
                resp.close()
                return None

            decomp = zlib.decompressobj(16 + zlib.MAX_WBITS)
            buf = b""
            sample_tags = {}
            char_rows = []
            bytes_read = 0
            max_bytes = 4 * 1024 * 1024

            try:
                for chunk in resp.iter_content(chunk_size=16384):
                    if not chunk:
                        continue
                    bytes_read += len(chunk)
                    buf += decomp.decompress(chunk)
                    while b"\n" in buf:
                        line_b, buf = buf.split(b"\n", 1)
                        line = line_b.decode("utf-8", errors="replace").rstrip("\r")
                        if line.startswith("!series_matrix_table_begin"):
                            return {"tags": sample_tags, "chars": char_rows}
                        if line.startswith("!Sample_characteristics_ch1"):
                            parts = [c.strip().strip('"') for c in line.split("\t")[1:]]
                            char_rows.append(parts)
                        elif line.startswith(
                            ("!Sample_geo_accession", "!Sample_title", "!Sample_source_name_ch1")
                        ):
                            tag, rest = (line.split("\t", 1) + [""])[:2]
                            sample_tags[tag] = [c.strip().strip('"') for c in rest.split("\t")]
                    if bytes_read >= max_bytes:
                        break
            finally:
                resp.close()

            return {"tags": sample_tags, "chars": char_rows} if (sample_tags or char_rows) else None
        except Exception:
            if attempt < max_retries - 1:
                time.sleep(0.8 + attempt * 0.9 + random.uniform(0.1, 0.4))
                continue
            return None
    return None


def _discover_matrix_urls_from_dir(session, matrix_dir_url):
    try:
        r = session.get(matrix_dir_url, timeout=(8, 12))
        if r.status_code != 200:
            return []
        files = re.findall(r'href="([^"]+_series_matrix\.txt\.gz)"', r.text)
        return [matrix_dir_url.rstrip("/") + "/" + f.lstrip("/") for f in dict.fromkeys(files)]
    except Exception:
        return []


def _extract_sample_records_from_headers(parsed_list):
    """Merge one or more parsed series_matrix headers into deduplicated per-sample records."""
    samples_by_gsm = {}
    anonymous_samples = []

    for parsed in parsed_list:
        tags = parsed.get("tags", {})
        char_rows = parsed.get("chars", [])
        gsms = tags.get("!Sample_geo_accession", [])
        titles = tags.get("!Sample_title", [])
        sources = tags.get("!Sample_source_name_ch1", [])
        n_cols = max(
            [len(gsms), len(titles), len(sources)] + [len(r) for r in char_rows] + [0]
        )

        for idx in range(n_cols):
            gsm = gsms[idx].strip() if idx < len(gsms) else ""
            title = titles[idx].strip() if idx < len(titles) else ""
            source = sources[idx].strip() if idx < len(sources) else ""
            chars = [
                r[idx].strip() for r in char_rows if idx < len(r) and r[idx].strip()
            ]
            rec = {"gsm": gsm, "title": title, "source": source, "chars": chars}
            if gsm:
                if gsm not in samples_by_gsm:
                    samples_by_gsm[gsm] = rec
                else:
                    # Merge additional characteristics if another platform adds clinical tags
                    existing_chars = set(samples_by_gsm[gsm]["chars"])
                    for c in chars:
                        if c not in existing_chars:
                            samples_by_gsm[gsm]["chars"].append(c)
                            existing_chars.add(c)
            else:
                anonymous_samples.append(rec)

    return list(samples_by_gsm.values()) if samples_by_gsm else anonymous_samples


_AGE_KEY_RE = re.compile(r"\bage\b|patient_age|subject_age|age_at_diagnosis|age_at_surgery", re.I)
_AGE_KEY_EXCLUDE_RE = re.compile(
    r"gestational|passage|bin|binary|group|cat|category|bracket|status|tier|range|median|mean|cutoff|threshold|cell|storage",
    re.I,
)
_AGE_NA_VALS = {"", "na", "n/a", "nan", "none", "null", "unknown", "missing", "not available", "nd", "--", "-"}


def _parse_age_info(samples):
    """Parse disease-agnostic sample ages across pediatric and adult cohorts, guarding
    against binary/grouped flags (e.g. 'age (bin): 1') and substring artifacts."""
    total = len(samples)
    if total == 0:
        return "No"

    numeric_ages = []
    grouped_count = 0

    for samp in samples:
        sample_age = None
        sample_grouped = False
        for c in samp["chars"]:
            if ":" not in c:
                continue
            k, v = c.split(":", 1)
            key_clean = k.strip().lower()
            val_clean = v.strip().lower()

            if not _AGE_KEY_RE.search(key_clean):
                continue
            if _AGE_KEY_EXCLUDE_RE.search(key_clean):
                if val_clean not in _AGE_NA_VALS:
                    sample_grouped = True
                continue
            if val_clean in _AGE_NA_VALS:
                continue
            if any(sym in val_clean for sym in ("<", ">", "to", "group", "young", "old")):
                sample_grouped = True
                continue
            if re.search(r"\d+\s*[-–]\s*\d+", val_clean):
                sample_grouped = True
                continue

            m = re.search(r"(\d+(?:\.\d+)?)", val_clean)
            if not m:
                continue
            num = float(m.group(1))
            if ("day" in val_clean or "days" in val_clean) and "year" not in val_clean and "month" not in val_clean:
                num = round(num / 365.25, 1)
            elif "month" in val_clean and "year" not in val_clean:
                num = round(num / 12.0, 1)
            if 0.0 <= num <= 120.0:
                if num in (0.0, 1.0, 2.0) and ("bin" in key_clean or "cat" in key_clean):
                    sample_grouped = True
                else:
                    sample_age = num
                    break

        if sample_age is not None:
            numeric_ages.append(sample_age)
        elif sample_grouped:
            grouped_count += 1

    # Extra guard: if extracted values collapse purely to discrete 0/1/2 flags, treat as grouped encoding
    if numeric_ages and set(numeric_ages).issubset({0.0, 1.0, 2.0}):
        return f"Grouped/Binary ({len(numeric_ages)}/{total})"

    if numeric_ages:
        n_valid = len(numeric_ages)
        min_a = int(min(numeric_ages)) if min(numeric_ages).is_integer() else round(min(numeric_ages), 1)
        max_a = int(max(numeric_ages)) if max(numeric_ages).is_integer() else round(max(numeric_ages), 1)
        return f"Yes ({n_valid}/{total}, {min_a}-{max_a}y)"

    if grouped_count > 0:
        return f"Grouped/Binary ({grouped_count}/{total})"

    return "No"


_PATIENT_ID_KEYS = re.compile(
    r"\b(?:patient|subject|donor|case|individual|pair)[_\s-]*(?:id|no|num|number|code)\b", re.I
)

_CELL_LINE_ORG_RE = re.compile(
    r"\b(cell[\s_-]*line|organoid|xenograft|pdx|immortalized|spheroid|primary[\s_-]+culture|cultured[\s_-]+cells|"
    r"atcc|ccle|a549|h1299|h1975|pc-?9|calu-?3|hela|hepg2|huh-?7|mcf-?7|mcf-?10a|mda-?mb-?\d+|t-?47d|"
    r"sk-?br-?3|bt-?474|bt-?20|hct-?116|sw-?480|caco-?2|k-?562|jurkat|thp-?1|u-?87|u-?251|lncap|pc-?3|"
    r"du-?145|nci-h\d+|beas-?2b|hek-?293)\b",
    re.I,
)
_BLOOD_MARROW_RE = re.compile(
    r"\b(peripheral[\s_-]*blood|whole[\s_-]*blood|venous[\s_-]*blood|cord[\s_-]*blood|blood|"
    r"pbmc|peripheral[\s_-]*blood[\s_-]*mononuclear|buffy[\s_-]*coat|leukocyte|mononuclear[\s_-]*cell|"
    r"bone[\s_-]*marrow|marrow|bma|white[\s_-]*blood[\s_-]*cell|wbc)\b",
    re.I,
)
_BODY_FLUID_CFDNA_RE = re.compile(
    r"\b(plasma|serum|cfdna|ctdna|cell[- ]free[\s_-]*dna|circulating[\s_-]*tumor[\s_-]*dna|"
    r"urine|saliva|csf|cerebrospinal[\s_-]*fluid|ascites|pleural[\s_-]*effusion|"
    r"bronchoalveolar[\s_-]*lavage|bal|balf|sputum|breast[\s_-]*milk|milk|colostrum|"
    r"stool|feces|fecal|synovial[\s_-]*fluid|vitreous|aqueous[\s_-]*humor|amniotic[\s_-]*fluid|"
    r"bile|pancreatic[\s_-]*juice|swab|nasopharyngeal|oropharyngeal|exosome|extracellular[\s_-]*vesicle|liquid[\s_-]*biopsy)\b",
    re.I,
)
_SOLID_TISSUE_RE = re.compile(
    r"\b(tissue|biopsy|resect(?:ed|ion)|surgical|specimen|tumor|tumour|carcinoma|adenocarcinoma|"
    r"sarcoma|glioma|melanoma|normal|adjacent|mammoplasty|paraffin|ffpe|frozen|snap[- ]frozen|"
    r"core[\s_-]*needle|mucosa|epithelium|stroma|parenchyma|lymph[\s_-]*node|metastasis|"
    r"lung|breast|liver|colon|colorectal|gastric|stomach|prostate|kidney|renal|pancreas|"
    r"brain|ovary|ovarian|skin|bladder|thyroid|esophag\w*|endometri\w*|cervix|cervical)\b",
    re.I,
)

_CONTROL_RE = re.compile(
    r"\b(adjacent[\s_-]*normal|normal[\s_-]*adjacent|matched[\s_-]*normal|non-?tumor|non-?cancer(?:ous)?|"
    r"non-?neoplastic|non-?malignant|normal|healthy|control|ctrl|benign|uninvolved|reduction[\s_-]*mammoplasty|"
    r"wild[\s_-]*type|wt|untreated|vehicle|dmso|mock|scramble|shctrl|sictrl|sham|placebo|"
    r"unaffected|disease-?free|no[\s_-]*disease|reference)\b",
    re.I,
)
_CASE_RE = re.compile(
    r"\b(tumor|tumour|cancer|carcinoma|adenocarcinoma|squamous|sarcoma|leukemia|leukaemia|"
    r"lymphoma|myeloma|melanoma|glioma|glioblastoma|neoplasm|neoplastic|malignant|malignancy|"
    r"invasive|metasta(?:sis|tic)|lesion|patient|case|affected|infected|positive|treated|treatment|"
    r"knockdown|knockout|ko|overexpress\w*|mutant|mutation|luad|lusc|nsclc|sclc|hcc|crc|"
    r"aml|all|cll|sle|copd|asthma|alzheimer|parkinson|diabetes|covid|sepsis|fibrosis|cirrhosis|hepatitis)\b",
    re.I,
)

_MEDIUM_CHAR_KEYS = (
    "tissue", "source", "sample", "specimen", "material", "cell_line", "cell line",
    "origin", "organ", "biofluid", "compartment", "anatomy", "site",
)
_PRIMARY_GROUP_KEYS = {
    "disease", "disease state", "disease_state", "disease status", "disease_status",
    "diagnosis", "sample type", "sample_type", "sample group", "sample_group",
    "tissue", "tissue type", "tissue_type", "tissue source", "tissue_source",
    "group", "condition", "phenotype", "health status", "health_status",
    "cancer status", "tumor status", "tumour status", "case/control", "case_control",
    "pathology", "histology", "histological type", "status", "source name",
}
_BINARY_GROUP_NO_KEYS = {
    "disease", "disease state", "disease_state", "disease status", "disease_status",
    "diagnosis", "tumor", "tumour", "cancer", "cancer status", "tumor status",
}
_NON_GROUP_SUBSTRINGS = (
    "death", "survival", "mortality", "relapse", "recurrence", "therapy", "treatment",
    "chemo", "hormone", "neoadjuvant", "radiation", "receptor", "node", "nodal",
    "stage", "grade", "smoking", "alcohol", "bmi", "age", "sex", "gender",
    "race", "ethnic", "batch", "plate", "lane", "rin", "barcode", "subtype",
    "bsc", "sentrix", "beadchip", "dataid", "ostime", "rstime", "overallsurvival",
    "organism", "protocol", "kit", "platform",
)
_EXPLICIT_CONTROL_WORDS = {
    "normal", "healthy", "control", "ctrl", "benign", "unaffected",
    "wt", "wild-type", "wild type", "non-tumor", "non-cancer", "adjacent normal",
}
_EXPLICIT_NO_VALS = {"none", "no", "negative"}


def _decode_coded_key_value(raw_key, raw_val):
    """If key embeds binary/enum legend like 'status(0=healthy,1=cancer)', map raw_val to its text label."""
    k_low = raw_key.lower()
    if any(bad in k_low for bad in _NON_GROUP_SUBSTRINGS) or re.search(r"\b(er|pr|her2)\b", k_low):
        return None
    if not any(ok in k_low for ok in ("status", "group", "disease", "diagnosis", "cancer", "tumor", "healthy", "normal", "control", "case")):
        return None
    pairs = re.findall(r"(\d+)\s*[=:]\s*([a-zA-Z][a-zA-Z0-9_\s-]{1,25}?)(?=[,);/]|$)", k_low)
    if not pairs:
        return None
    code_map = {code.strip(): label.strip() for code, label in pairs}
    return code_map.get(raw_val.strip().lower())


def _extract_pair_token(samp, char_dict):
    for k, v in char_dict.items():
        if _PATIENT_ID_KEYS.search(k) and v.lower() not in _AGE_NA_VALS:
            return f"id:{v.lower()}"
    title = samp["title"].strip()
    m = re.match(
        r"^(?:tumor|tumour|case|normal|adjacent[\s_-]*normal|non-?tumor|cancer|benign|control)[\s_-]+(\d{1,4}|[a-z]{1,3}\d+)$",
        title,
        re.I,
    )
    if m:
        return f"t:{m.group(1).lower()}"
    m2 = re.match(r"^([a-z0-9_-]{2,20})[\s_-]+(?:tumor|tumour|case|normal|control|t|n)$", title, re.I)
    if m2 and not re.search(r"sample\d*$", m2.group(1), re.I):
        return f"p:{m2.group(1).lower()}"
    return None


def _classify_sample_medium(samp, char_dict):
    """Classify sample medium into one of 4 neutral categories:
    Cell Line/Organoid, Blood/Bone Marrow, Body Fluid/cfDNA, Solid Tissue (or None)."""
    ctx_parts = [samp["source"], samp["title"]]
    for k, v in char_dict.items():
        if any(mk in k for mk in _MEDIUM_CHAR_KEYS) and v.lower() not in _AGE_NA_VALS:
            ctx_parts.append(f"{k}: {v}")
    medium_ctx = " | ".join(ctx_parts)

    cell_line_val = (char_dict.get("cell line") or char_dict.get("cell_line") or "").strip().lower()
    if (cell_line_val and cell_line_val not in _AGE_NA_VALS and cell_line_val not in {"no", "none", "false"}) or _CELL_LINE_ORG_RE.search(medium_ctx):
        return "Cell Line/Organoid"
    if _BLOOD_MARROW_RE.search(medium_ctx):
        return "Blood/Bone Marrow"
    if _BODY_FLUID_CFDNA_RE.search(medium_ctx):
        return "Body Fluid/cfDNA"
    if _SOLID_TISSUE_RE.search(medium_ctx):
        return "Solid Tissue"
    return None


def _classify_sample_group(samp, char_dict):
    """Classify sample into disease-agnostic Case / Control / Unclassified using value-first
    matching while ignoring key legends and clinical outcome/treatment attributes."""
    primary_vals = []
    secondary_vals = []

    for k, v in char_dict.items():
        vl = v.strip().lower()
        if vl in _AGE_NA_VALS:
            continue

        decoded = _decode_coded_key_value(k, v)
        effective_val = decoded if decoded else vl
        base_key = re.sub(r"\([^)]*\)", "", k).strip().lower()

        if any(bad in base_key for bad in _NON_GROUP_SUBSTRINGS) or re.search(r"\b(er|pr|her2)\b", base_key):
            continue

        if base_key in _PRIMARY_GROUP_KEYS:
            if effective_val in _EXPLICIT_CONTROL_WORDS:
                return "control"
            if base_key in _BINARY_GROUP_NO_KEYS and effective_val in _EXPLICIT_NO_VALS:
                return "control"
            primary_vals.append(effective_val)
        else:
            secondary_vals.append(effective_val)

    def _clean_noise(txt):
        return re.sub(r"\bnormal\s+(?:karyotype|range|bmi|weight)\b", "", txt, flags=re.I)

    source_title = _clean_noise(f"{samp['source']} | {samp['title']}")
    primary_ctx = _clean_noise(" | ".join([source_title] + primary_vals))

    # 1. Explicit control signals on source/title or primary grouping values
    if _CONTROL_RE.search(primary_ctx):
        if re.search(
            r"\bnon-?tumor\b|\badjacent|\bnormal\b|\bbenign\b|\bhealthy\b|\bmammoplasty\b|"
            r"\bcontrol\b|\buntreated\b|\bvehicle\b|\bdmso\b|\bmock\b|\bwild[\s_-]*type\b|"
            r"\bunaffected\b|\bno[\s_-]*disease\b",
            primary_ctx,
            re.I,
        ):
            return "control"

    # 2. Explicit case signals on source/title or primary grouping values
    if _CASE_RE.search(primary_ctx):
        return "case"

    # 3. Fallback to non-outcome secondary attribute values only (never key text)
    sec_ctx = _clean_noise(" | ".join(secondary_vals))
    if sec_ctx:
        if _CONTROL_RE.search(sec_ctx):
            if re.search(
                r"\bnon-?tumor\b|\badjacent|\bnormal\b|\bbenign\b|\bhealthy\b|\bcontrol\b|"
                r"\buntreated\b|\bvehicle\b|\bdmso\b|\bmock\b|\bwild[\s_-]*type\b|\bunaffected\b",
                sec_ctx,
                re.I,
            ):
                return "control"
        if _CASE_RE.search(sec_ctx):
            return "case"

    return "unclassified"


def _parse_sample_groups(samples):
    """Summarize disease-agnostic Case/Control/Unclassified counts, paired status, and sample media."""
    total = len(samples)
    if total == 0:
        return "Matrix unavailable"

    counts = {"case": 0, "control": 0, "unclassified": 0}
    media_counts = {}
    case_pair_ids = set()
    control_pair_ids = set()
    explicit_paired = False

    for samp in samples:
        char_dict = {}
        for c in samp["chars"]:
            if ":" in c:
                k, v = c.split(":", 1)
                char_dict[k.strip().lower()] = v.strip()

        full_lower = " | ".join([samp["title"], samp["source"]] + samp["chars"]).lower()
        if any(w in full_lower for w in ("paired", "matched normal", "matched tumor", "matched pair", "matched control")):
            explicit_paired = True

        medium = _classify_sample_medium(samp, char_dict)
        if medium:
            media_counts[medium] = media_counts.get(medium, 0) + 1

        group = _classify_sample_group(samp, char_dict)
        counts[group] += 1

        pair_tok = _extract_pair_token(samp, char_dict)
        if pair_tok:
            if group == "case":
                case_pair_ids.add(pair_tok)
            elif group == "control":
                control_pair_ids.add(pair_tok)

    parts = []
    if counts["case"]:
        parts.append(f"Case: {counts['case']}")
    if counts["control"]:
        parts.append(f"Control: {counts['control']}")
    if counts["unclassified"]:
        parts.append(f"Unclassified: {counts['unclassified']}")

    paired_overlap = case_pair_ids & control_pair_ids
    if len(paired_overlap) >= 2:
        parts.append(f"Paired ({len(paired_overlap)} pairs)")
    elif explicit_paired and counts["case"] and counts["control"]:
        parts.append("Paired")

    summary = ", ".join(parts) if parts else f"Unclassified: {total}"
    if media_counts:
        media_ordered = [m for m, _ in sorted(media_counts.items(), key=lambda kv: (-kv[1], kv[0]))]
        summary += f" [{', '.join(media_ordered)}]"
    return summary


def _sniff_single_gse(gse, gpl_nums, cache_dict):
    """Fetch or return cached (age_info, sample_groups) for a single GSE."""
    if gse in cache_dict and cache_dict[gse].get("status") in ("ok", "no_matrix"):
        entry = cache_dict[gse]
        return entry["age_info"], entry["sample_groups"]

    folder = geo_ftp_folder(gse)
    matrix_base = f"https://ftp.ncbi.nlm.nih.gov/geo/series/{folder}/{gse}/matrix/"
    session = requests.Session()
    session.headers.update({"User-Agent": "FGTD-MatrixSniffer/1.0"})

    parsed_list = []
    ordered_gpls = sorted(gpl_nums, key=lambda g: METHYLATION_GPL_PRIORITY.get(g, 99))

    if len(ordered_gpls) <= 1:
        urls = [f"{matrix_base}{gse}_series_matrix.txt.gz"]
        if ordered_gpls:
            urls.append(f"{matrix_base}{gse}-GPL{ordered_gpls[0]}_series_matrix.txt.gz")
        for u in urls:
            res = _stream_sniff_matrix_url(session, u)
            if res:
                parsed_list.append(res)
                break
    else:
        # Multi-platform: check GPL-suffixed matrix files first (up to 3 platforms) to avoid 404 on bare filename
        for g in ordered_gpls[:3]:
            res = _stream_sniff_matrix_url(session, f"{matrix_base}{gse}-GPL{g}_series_matrix.txt.gz")
            if res:
                parsed_list.append(res)
        if not parsed_list:
            res = _stream_sniff_matrix_url(session, f"{matrix_base}{gse}_series_matrix.txt.gz")
            if res:
                parsed_list.append(res)

    # Final fallback: list matrix/ HTML directory if standard names 404'd
    if not parsed_list:
        for u in _discover_matrix_urls_from_dir(session, matrix_base)[:2]:
            res = _stream_sniff_matrix_url(session, u)
            if res:
                parsed_list.append(res)

    if not parsed_list:
        return "No (no matrix)", "Matrix unavailable"

    samples = _extract_sample_records_from_headers(parsed_list)
    age_info = _parse_age_info(samples)
    sample_groups = _parse_sample_groups(samples)

    cache_dict[gse] = {
        "status": "ok",
        "age_info": age_info,
        "sample_groups": sample_groups,
    }
    return age_info, sample_groups


def _enrich_series_matrix_metadata(records_meta, max_sniff=None):
    """Concurrently sniff series_matrix.txt.gz headers with local JSON cache."""
    if not records_meta:
        return {}

    cache_dict = _load_matrix_cache()
    # By default sniff all records if <= 500, otherwise top 200 (after citation/sample prioritization)
    limit = len(records_meta) if max_sniff is None and len(records_meta) <= 500 else (max_sniff or 200)
    targets = records_meta[:limit]

    to_fetch = [m for m in targets if m["gse"] not in cache_dict]
    logging.info(
        f"Streaming series_matrix header sniff: {len(targets)} target datasets ({len(targets) - len(to_fetch)} cache hits, {len(to_fetch)} to stream)..."
    )

    results = {}
    for m in targets:
        gse = m["gse"]
        if gse in cache_dict:
            results[gse] = (cache_dict[gse]["age_info"], cache_dict[gse]["sample_groups"])

    if to_fetch:
        local_updates = {}
        with ThreadPoolExecutor(max_workers=5) as executor:
            future_map = {
                executor.submit(_sniff_single_gse, m["gse"], m["gpl_nums"], {}): m["gse"]
                for m in to_fetch
            }
            for fut in as_completed(future_map):
                gse = future_map[fut]
                try:
                    age_info, sample_groups = fut.result()
                    results[gse] = (age_info, sample_groups)
                    if sample_groups != "Matrix unavailable":
                        local_updates[gse] = {
                            "status": "ok",
                            "age_info": age_info,
                            "sample_groups": sample_groups,
                        }
                except Exception as exc:
                    logging.debug(f"Matrix sniff failed for {gse}: {exc}")
                    results[gse] = ("No (error)", "Matrix unavailable")

        if local_updates:
            cache_dict.update(local_updates)
            _save_matrix_cache(cache_dict)

    return results


# ---------------------------------------------------------------------------
# Excel / CSV Output with Native Cell Hyperlinks (Zero =HYPERLINK formulas!)
# ---------------------------------------------------------------------------

def create_output_file(dataframe, query, file_type):
    random_number = random.randint(1, 10000)
    random_letter = random.choice(string.ascii_letters)
    safe_query = re.sub(r'[\\/*?:"<>|()\[\]]', "_", query)
    safe_query = re.sub(r"_+", "_", safe_query)
    safe_query = safe_query.strip("_ ")[:20] or "geo_search"

    if file_type.lower() == "excel":
        file_name = f"{safe_query}_analysis_{random_number}{random_letter}.xlsx"
        dataframe.to_excel(file_name, index=False)

        workbook = load_workbook(file_name)
        sheet = workbook.active
        sheet.title = "GEO Datasets"

        if sheet.max_row >= 1 and sheet.max_column >= 1:
            sheet.auto_filter.ref = sheet.dimensions
            sheet.freeze_panes = "A2"

        header_font = Font(bold=True)
        for col_idx in range(1, sheet.max_column + 1):
            sheet.cell(row=1, column=col_idx).font = header_font

        link_font = Font(color="0000FF", underline="single")

        # 1. Accession/ID columns: keep plain text value + attach native cell.hyperlink
        if "GSE" in dataframe.columns:
            col_idx = dataframe.columns.get_loc("GSE") + 1
            for row_idx in range(2, len(dataframe) + 2):
                cell = sheet.cell(row=row_idx, column=col_idx)
                val = str(cell.value or "").strip()
                if val.upper().startswith("GSE"):
                    cell.value = val.upper()
                    cell.hyperlink = f"https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc={val.upper()}"
                    cell.font = link_font

        if "PMID" in dataframe.columns:
            col_idx = dataframe.columns.get_loc("PMID") + 1
            for row_idx in range(2, len(dataframe) + 2):
                cell = sheet.cell(row=row_idx, column=col_idx)
                val = str(cell.value or "").strip()
                if val.isdigit():
                    cell.value = val
                    cell.hyperlink = f"https://pubmed.ncbi.nlm.nih.gov/{val}"
                    cell.font = link_font
                elif val == "":
                    cell.value = None

        if "BioProject link" in dataframe.columns:
            col_idx = dataframe.columns.get_loc("BioProject link") + 1
            for row_idx in range(2, len(dataframe) + 2):
                cell = sheet.cell(row=row_idx, column=col_idx)
                val = str(cell.value or "").strip()
                if val.startswith("PRJ"):
                    cell.hyperlink = f"https://www.ncbi.nlm.nih.gov/bioproject/{val}"
                    cell.font = link_font
                elif val.startswith("https:"):
                    cell.hyperlink = val
                    cell.font = link_font

        # 2. URL columns: plain text URL + native cell.hyperlink
        url_columns = [
            "Series Matrix Link",
            "SOFT formatted family file(s) Link",
            "MINiML formatted family file(s) Link",
            "Geo2R",
            "Other link and GDV",
            "SRA Run Selector",
        ]
        for column_name in url_columns:
            if column_name in dataframe.columns:
                col_idx = dataframe.columns.get_loc(column_name) + 1
                for row_idx in range(2, len(dataframe) + 2):
                    cell = sheet.cell(row=row_idx, column=col_idx)
                    val = str(cell.value or "").strip()
                    if val.startswith("https:"):
                        cell.hyperlink = val
                        cell.font = link_font

        width_overrides = {
            "PMID": 14,
            "Title": 48,
            "GSE": 14,
            "Assay_Type": 16,
            "Has_Raw_Data": 14,
            "Age_Info": 30,
            "Sample_Groups": 38,
            "Citations": 12,
            "Samples": 12,
            "Date": 14,
            "GPL": 18,
            "Platform": 38,
            "Supplementary Files": 22,
            "Organisms": 20,
            "Study_Type_Extracted": 32,
            "Summary": 55,
        }
        for idx, col_name in enumerate(dataframe.columns, start=1):
            col_letter = sheet.cell(row=1, column=idx).column_letter
            sheet.column_dimensions[col_letter].width = width_overrides.get(col_name, 20)

        workbook.save(file_name)
        logging.info(f"Excel file saved as {file_name}")

    elif file_type.lower() == "csv":
        file_name = f"{safe_query}_analysis_{random_number}{random_letter}.csv"
        dataframe.to_csv(file_name, index=False, encoding="utf-8-sig")
        logging.info(f"CSV file saved as {file_name}")
    else:
        raise ValueError("File type must be either 'excel' or 'csv'")

    return file_name


def process_data(
    query,
    email=None,
    num_pages1=None,
    keyword1="",
    m_s="",
    file_type="excel",
    mode="normal",
    generate_file=True,
    remove=True,
    filters=None,
    api_key=None,
    max_results=None,
    sniff_matrix=True,
    max_matrix_sniff=None,
    raw_query=None,
    auto_spell=True,
):
    """Retrieve complete GEO Series results via NCBI E-utilities, classify Assay_Type & Has_Raw_Data,
    stream series_matrix.txt.gz headers for Age_Info & Sample_Groups, and export clean tables."""
    keyword1 = "" if keyword1 is None else str(keyword1)
    m_s = "" if m_s is None else str(m_s)

    resolved_key = _resolve_api_key(api_key)
    client = _RateLimitedNCBIClient(email=email, api_key=resolved_key)
    Entrez.email = client.email
    Entrez.api_key = resolved_key

    if resolved_key:
        logging.info("NCBI API key in use: request limit up to <=9.5 req/s.")
    else:
        logging.info("No NCBI API key provided: running in <=2.8 req/s standard mode.")

    user_keywords = list(dict.fromkeys(k.strip().lower() for k in keyword1.split(",") if k.strip()))
    user_mesh = list(dict.fromkeys(ms.strip() for ms in m_s.split(",") if ms.strip()))
    all_columns = CORE_COLUMNS + user_keywords + user_mesh

    full_term = _build_query_with_filters(query, filters=filters)

    # Check NCBI espell before launching esearch; auto-correct clear user typos
    core_text = (raw_query or "").strip() or _extract_core_query_text(query)
    spell_info = check_spelling_ncbi(core_text, client=client) if auto_spell else {"has_correction": False, "original": core_text, "corrected": core_text}
    spelling_correction = {"applied": False, "original": core_text, "corrected": spell_info["corrected"]}
    if auto_spell and spell_info.get("has_correction"):
        corrected_text = spell_info["corrected"]
        if core_text and re.search(re.escape(core_text), full_term, flags=re.I):
            full_term = re.sub(re.escape(core_text), lambda _: corrected_text, full_term, count=1, flags=re.I)
        else:
            full_term = _build_query_with_filters(corrected_text, filters=filters)
        spelling_correction["applied"] = True
        logging.info(f"NCBI eSpell auto-corrected query: '{core_text}' -> '{corrected_text}'")

    logging.info(f"Starting E-utilities search for query: {full_term} (mode={mode})")

    gds_uids, _ = _esearch_all_gds_ids(client, full_term, max_results=max_results)
    if not gds_uids:
        logging.warning("No GDS records matched the query.")
        empty_df = pd.DataFrame(columns=all_columns)
        file_path = create_output_file(empty_df, query, file_type) if generate_file else "No file generated"
        return {
            "df_scores": [],
            "pmid_list": [],
            "gse_codes": [],
            "dataframe": [],
            "file_path": file_path,
            "json_data": "[]",
            "spelling_correction": spelling_correction,
        }

    logging.info(f"Fetching esummary for {len(gds_uids)} GDS records...")
    raw_records = _esummary_gds_records(client, gds_uids, batch_size=200)

    series_records = [
        rec
        for rec in raw_records
        if str(rec.get("entrytype", "")).upper() == "GSE"
        or str(rec.get("accession", "")).upper().startswith("GSE")
    ]
    logging.info(f"Filtered {len(series_records)} GSE Series records.")

    all_gpl_nums = []
    for rec in series_records:
        all_gpl_nums.extend(_parse_gpl_tokens(rec.get("gpl")))
    all_gpl_nums = list(dict.fromkeys(all_gpl_nums))
    gpl_title_map = _resolve_gpl_titles(client, all_gpl_nums)
    logging.info(f"Resolved {len(gpl_title_map)}/{len(all_gpl_nums)} GPL platform titles.")

    all_pmids = []
    primary_pmids = []
    for rec in series_records:
        pmids = [str(p).strip() for p in (rec.get("pubmedids") or []) if str(p).strip()]
        if pmids:
            primary_pmids.append(pmids[0])
            all_pmids.extend(pmids)
    unique_all_pmids = list(dict.fromkeys(all_pmids))
    unique_primary_pmids = list(dict.fromkeys(primary_pmids))

    cited_map = _fetch_all_citations(client, unique_all_pmids)
    medline_map = _fetch_medline_batch(client, unique_primary_pmids)

    pre_rows = []
    gse_codes = []
    found_pmid_list = []
    sniff_targets = []

    for rec in series_records:
        gse = str(rec.get("accession", "")).strip().upper()
        if not gse:
            continue
        gse_codes.append(gse)

        gse_title = str(rec.get("title", "")).strip() or gse
        summary_text = str(rec.get("summary", "")).strip()
        pdat_iso = _normalize_pdat(rec.get("pdat"))

        raw_samples = rec.get("samples") if isinstance(rec.get("samples"), list) else []
        try:
            samples_count = int(rec.get("n_samples"))
        except (TypeError, ValueError):
            samples_count = len(raw_samples)

        gpl_nums = _parse_gpl_tokens(rec.get("gpl"))
        gpl_codes_str = "; ".join(f"GPL{n}" for n in gpl_nums) if gpl_nums else "Not found"
        gpl_desc_parts = [gpl_title_map.get(n, f"GPL{n}") for n in gpl_nums]
        platform_desc = "; ".join(gpl_desc_parts) if gpl_desc_parts else "Not found"

        supp_files_str = _format_supp_files(rec.get("suppfile"))
        organisms = str(rec.get("taxon", "")).strip() or "Not found"
        study_type = str(rec.get("gdstype", "")).strip() or "Not found"

        assay_type = classify_assay_type(
            gpl_nums, platform_desc, study_type, title=gse_title, summary=summary_text
        )
        has_raw_data = detect_has_raw_data(supp_files_str)

        bioproject = str(rec.get("bioproject", "")).strip()
        bioproject_val = bioproject if bioproject else "Not found"
        geo2r_link = (
            f"https://www.ncbi.nlm.nih.gov/geo/geo2r/?acc={gse}"
            if str(rec.get("geo2r", "")).strip().lower() == "yes"
            else "Not found"
        )

        is_hts = "high throughput sequencing" in study_type.lower()
        other_gdv_link = (
            f"https://www.ncbi.nlm.nih.gov/geo/download/?acc={gse}" if is_hts else "Not found"
        )
        sra_link = (
            f"https://www.ncbi.nlm.nih.gov/Traces/study/?acc={bioproject}"
            if (is_hts and bioproject)
            else "Not found"
        )

        ftp_base = f"https://ftp.ncbi.nlm.nih.gov/geo/series/{geo_ftp_folder(gse)}/{gse}"
        series_matrix_link = f"{ftp_base}/matrix/"
        soft_link = f"{ftp_base}/soft/"
        miniml_link = f"{ftp_base}/miniml/"

        pmids = [str(p).strip() for p in (rec.get("pubmedids") or []) if str(p).strip()]
        if pmids:
            primary_pmid = pmids[0]
            found_pmid_list.append(primary_pmid)
            union_cited = set()
            for p in pmids:
                union_cited.update(cited_map.get(p, set()))
            citations_count = int(len(union_cited))

            med_info = medline_map.get(primary_pmid, {})
            title_val = med_info.get("title") or gse_title
            pmid_val = primary_pmid
            abstract_text = med_info.get("abstract", "")
            mesh_terms_lower = {m.lower() for m in med_info.get("mesh", [])}
        else:
            citations_count = 0
            pmid_val = ""
            title_val = gse_title
            abstract_text = ""
            mesh_terms_lower = set()

        row = {
            "PMID": pmid_val,
            "Title": title_val,
            "GSE": gse,
            "Assay_Type": assay_type,
            "Has_Raw_Data": has_raw_data,
            "Age_Info": "Not checked",
            "Sample_Groups": "Not checked",
            "Citations": citations_count,
            "Samples": samples_count,
            "Date": pdat_iso,
            "GPL": gpl_codes_str,
            "Platform": platform_desc,
            "Supplementary Files": supp_files_str,
            "Organisms": organisms,
            "Study_Type_Extracted": study_type,
            "Summary": summary_text,
            "Series Matrix Link": series_matrix_link,
            "SOFT formatted family file(s) Link": soft_link,
            "MINiML formatted family file(s) Link": miniml_link,
            "BioProject link": bioproject_val,
            "Geo2R": geo2r_link,
            "Other link and GDV": other_gdv_link,
            "SRA Run Selector": sra_link,
        }

        searchable_text = f"{gse_title} {summary_text} {abstract_text}".lower()
        for kw in user_keywords:
            row[kw] = 1 if kw in searchable_text else 0

        for ms in user_mesh:
            row[ms] = 1 if ms.lower() in mesh_terms_lower else 0

        pre_rows.append(row)
        sniff_targets.append(
            {
                "gse": gse,
                "gpl_nums": gpl_nums,
                "citations": citations_count,
                "samples": samples_count,
                "date": pdat_iso,
            }
        )

    # Prioritize by Citations desc, Samples desc, Date desc before sniffing (if capped)
    sniff_targets.sort(key=lambda x: (x["citations"], x["samples"], x["date"]), reverse=True)
    if sniff_matrix and sniff_targets:
        matrix_info = _enrich_series_matrix_metadata(sniff_targets, max_sniff=max_matrix_sniff)
        for row in pre_rows:
            gse = row["GSE"]
            if gse in matrix_info:
                row["Age_Info"], row["Sample_Groups"] = matrix_info[gse]

    df = pd.DataFrame(pre_rows, columns=all_columns)

    if not df.empty:
        df["Citations"] = pd.to_numeric(df["Citations"], errors="coerce").fillna(0).astype(int)
        df["Samples"] = pd.to_numeric(df["Samples"], errors="coerce").fillna(0).astype(int)
        df = df.sort_values(
            by=["Citations", "Samples", "Date"],
            ascending=[False, False, False],
            kind="mergesort",
        ).reset_index(drop=True)

    if remove and not df.empty:
        protected = set(CORE_COLUMNS)
        cols_to_drop = []
        for col in df.columns:
            if col in protected:
                continue
            series = df[col]
            if (series == 0).all() or (series.astype(str).str.strip() == "").all():
                cols_to_drop.append(col)
        if cols_to_drop:
            df.drop(columns=cols_to_drop, inplace=True)

    if generate_file:
        file_path = create_output_file(df, query, file_type)
    else:
        file_path = "No file generated"

    df_clean = df.replace({np.nan: None})
    json_data = df_clean.to_json(orient="records")
    df_dict = df_clean.to_dict(orient="records")

    return {
        "df_scores": [],
        "pmid_list": list(dict.fromkeys(found_pmid_list)),
        "gse_codes": gse_codes,
        "dataframe": df_dict,
        "file_path": file_path,
        "json_data": json_data,
        "spelling_correction": spelling_correction,
    }


if __name__ == "__main__":
    study_types = [
        "Methylation profiling by SNP array",
        "Methylation profiling by array",
        "Methylation profiling by genome tiling array",
        "Methylation profiling by high throughput sequencing",
    ]
    res = process_data(
        query="breast cancer",
        email=None,
        keyword1="methylation",
        m_s="",
        file_type="excel",
        mode="normal",
        generate_file=True,
        remove=True,
        filters={"organism": ["Homo sapiens"], "study_type": study_types},
    )
    print(f"Total rows: {len(res['dataframe'])}, file_path: {res['file_path']}")
    for target in ("GSE37754", "GSE66313", "GSE20711"):
        hit = [r for r in res["dataframe"] if r.get("GSE") == target]
        if hit:
            r = hit[0]
            print(
                target,
                "-> Assay:", r.get("Assay_Type"),
                "| Raw:", r.get("Has_Raw_Data"),
                "| Age:", r.get("Age_Info"),
                "| Groups:", r.get("Sample_Groups"),
                "| PMID:", repr(r.get("PMID")),
            )
