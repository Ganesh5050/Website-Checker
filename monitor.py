#!/usr/bin/env python3
"""
24/7 Availability & Uptime Monitor for Southeast Asian Government Portals (PHL & IDN).

Pure Python 3.10+ standard-library probe script designed for GitHub Actions and
static GitHub Pages hosting. Logs all timestamps strictly in IST (UTC+5:30).

Statuses (3 only):
- ACTIVE:      HTTP 2xx and no maintenance notice detected.
- MAINTENANCE: Maintenance notice detected in visible body text (NO retry).
- INACTIVE:    Completely Down — decided after a site fails to open in 45s,
               then fails the 2-minute fallback wait, +5m retry, and +10m retry.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import gzip
import html
import http.cookiejar
import json
import os
import re
import socket
import ssl
import time
import urllib.error
import urllib.request
import zlib
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterable

IST = timezone(timedelta(hours=5, minutes=30))
TIMESTAMP_FORMAT = "%Y-%m-%d %H:%M IST"
DEFAULT_TIMEOUT_SECONDS = 45
DEFAULT_FALLBACK_TIMEOUT_SECONDS = 120
DEFAULT_FALLBACK_WAIT_SECONDS = 120
MAX_BODY_BYTES = 512 * 1024  # 512 KB cap per response body
DEFAULT_RETENTION_DAYS = 90

CHROME_124_HEADERS: dict[str, str] = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "sec-ch-ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
    "Accept": (
        "text/html,application/xhtml+xml,application/xml;q=0.9,"
        "image/avif,image/webp,image/apng,*/*;q=0.8"
    ),
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate",
    "Connection": "keep-alive",
    "Upgrade-Insecure-Requests": "1",
}

MAINTENANCE_PHRASES: tuple[str, ...] = (
    "down for maintenance",
    "under maintenance",
    "scheduled maintenance",
    "system maintenance",
    "site maintenance",
    "website maintenance",
    "maintenance in progress",
    "pemeliharaan",
    "sedang dalam perbaikan",
)

SCRIPT_STYLE_RE = re.compile(
    r"<(script|style)\b[^>]*>.*?</\1>|<!--.*?-->",
    re.IGNORECASE | re.DOTALL,
)
TAG_RE = re.compile(r"<[^>]+>")
WHITESPACE_RE = re.compile(r"\s+")


@dataclass(frozen=True)
class PortalTarget:
    country: str
    source_id: str
    portal_name: str
    url: str
    probe_region: str = "local"


PORTALS: tuple[PortalTarget, ...] = (
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_ibig",
        portal_name="Pag-IBIG Fund",
        url="https://www.pagibigfundservices.com/virtualpagibig/OPF.aspx?PT=MC",
    ),
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_driving_license",
        portal_name="LTO Portal",
        url="https://portal.lto.gov.ph/ords/f?p=1200:HOME::",
    ),
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_business_name_search",
        portal_name="DTI BNRS",
        url="https://bnrs.dti.gov.ph/search",
        probe_region="asia",
    ),
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_prc",
        portal_name="PRC Licensure",
        url="https://verification.prc.gov.ph/",
    ),
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_sec",
        portal_name="SEC Philippines",
        url="https://checkwithsec.sec.gov.ph/",
        probe_region="asia",
    ),
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_sss",
        portal_name="SSS Employer",
        url="https://employer.sss.gov.ph/employer/rcscsp/pages/csp_web_index.jsp",
    ),
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_umid_sss",
        portal_name="SSS Member / UMID",
        url="https://member.sss.gov.ph/members/",
    ),
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_tin",
        portal_name="BIR TIN (ORUS)",
        url="https://orus.bir.gov.ph/",
        probe_region="asia",
    ),
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_philsys",
        portal_name="PhilSys PSA eVerify",
        url="https://verify.philsys.gov.ph/",
    ),
    PortalTarget(
        country="PHL",
        source_id="verify_with_source_phl_nbi",
        portal_name="NBI Clearance",
        url="https://clearance.nbi.gov.ph/",
    ),
    PortalTarget(
        country="IDN",
        source_id="verify_with_source_idn_nib",
        portal_name="OSS RBA Business",
        url="https://oss.go.id/",
    ),
    PortalTarget(
        country="IDN",
        source_id="verify_with_source_idn_skk",
        portal_name="AHU Online Legal",
        url="https://ahu.go.id/",
    ),
    PortalTarget(
        country="IDN",
        source_id="verify_with_source_idn_ktp",
        portal_name="Dukcapil Identity",
        url="https://dukcapil.kemendagri.go.id/",
        probe_region="asia",
    ),
    PortalTarget(
        country="IDN",
        source_id="verify_with_source_idn_npwp",
        portal_name="DJP Online Tax",
        url="https://djponline.pajak.go.id/",
    ),
    PortalTarget(
        country="IDN",
        source_id="verify_with_source_idn_court_record_check",
        portal_name="Mahkamah Agung",
        url="https://putusan3.mahkamahagung.go.id/",
        probe_region="asia",
    ),
)

LATEST_FIELDNAMES: tuple[str, ...] = (
    "country",
    "source_id",
    "portal_name",
    "url",
    "status",
    "http_code",
    "latency_ms",
    "checked_at_ist",
    "final_url",
    "retry_stage",
    "detail",
)

HISTORY_FIELDNAMES: tuple[str, ...] = (
    "checked_at_ist",
    "country",
    "source_id",
    "status",
    "http_code",
    "latency_ms",
    "retry_stage",
)


@dataclass
class ProbeResult:
    country: str
    source_id: str
    portal_name: str
    url: str
    status: str
    http_code: int
    latency_ms: int
    checked_at_ist: str
    final_url: str
    retry_stage: str
    detail: str


def decode_body(raw_bytes: bytes, headers: object) -> str:
    """Decompress gzip/deflate HTTP response bodies and decode to text."""
    if not raw_bytes:
        return ""

    encoding = ""
    charset = "utf-8"
    if hasattr(headers, "get"):
        encoding = (headers.get("Content-Encoding") or "").lower().strip()
        content_type = headers.get("Content-Type") or ""
        charset_match = re.search(r"charset=([^\s;\"']+)", content_type, re.IGNORECASE)
        if charset_match:
            charset = charset_match.group(1).strip()

    data = raw_bytes
    if "gzip" in encoding:
        try:
            data = gzip.decompress(raw_bytes)
        except OSError:
            try:
                data = zlib.decompress(raw_bytes, 16 + zlib.MAX_WBITS)
            except zlib.error:
                data = raw_bytes
    elif "deflate" in encoding:
        try:
            data = zlib.decompress(raw_bytes)
        except zlib.error:
            try:
                data = zlib.decompress(raw_bytes, -zlib.MAX_WBITS)
            except zlib.error:
                data = raw_bytes

    try:
        return data.decode(charset, errors="replace")
    except LookupError:
        return data.decode("utf-8", errors="replace")


def extract_visible_text(raw_html: str) -> str:
    """Strip scripts, styles, comments, and HTML tags to inspect visible page text."""
    if not raw_html:
        return ""
    cleaned = SCRIPT_STYLE_RE.sub(" ", raw_html)
    cleaned = TAG_RE.sub(" ", cleaned)
    cleaned = html.unescape(cleaned)
    return WHITESPACE_RE.sub(" ", cleaned).strip()


def find_maintenance_phrase(visible_text: str) -> str | None:
    """Return the matched maintenance phrase if present in visible text."""
    if not visible_text:
        return None
    lowered = visible_text.lower()
    for phrase in MAINTENANCE_PHRASES:
        if phrase in lowered:
            return phrase
    return None


def classify_response(
    http_code: int,
    visible_text: str,
    reason: str = "",
    note: str = "",
) -> tuple[str, str]:
    """
    Strictly 3-status classification hierarchy:
      1. Maintenance notice in body -> MAINTENANCE (regardless of HTTP code; no retry)
      2. HTTP 2xx                   -> ACTIVE
      3. Everything else (403/4xx/5xx/network error) -> INACTIVE (Completely Down)
    """
    matched_phrase = find_maintenance_phrase(visible_text)
    suffix = f" ({note})" if note else ""

    if matched_phrase:
        return (
            "MAINTENANCE",
            f"Matched maintenance notice '{matched_phrase}' (HTTP {http_code}) — no retry{suffix}",
        )

    if 200 <= http_code < 300:
        return "ACTIVE", f"HTTP {http_code} OK{suffix}"

    label = f"HTTP {http_code}"
    if reason:
        label = f"{label} {reason}"
    return "INACTIVE", f"{label}{suffix}"


def _execute_http_get(
    url: str,
    timeout: int,
    verify_tls: bool,
) -> tuple[int, str, str, str]:
    """Perform a single GET request and return (http_code, reason, final_url, body_text)."""
    ssl_ctx = ssl.create_default_context()
    if not verify_tls:
        ssl_ctx.check_hostname = False
        ssl_ctx.verify_mode = ssl.CERT_NONE

    cookie_jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(cookie_jar),
        urllib.request.HTTPSHandler(context=ssl_ctx),
    )
    req = urllib.request.Request(url, headers=CHROME_124_HEADERS, method="GET")

    try:
        with opener.open(req, timeout=timeout) as resp:
            raw_bytes = resp.read(MAX_BODY_BYTES)
            body_text = decode_body(raw_bytes, resp.headers)
            return resp.status, getattr(resp, "reason", "OK") or "OK", resp.geturl(), body_text
    except urllib.error.HTTPError as exc:
        try:
            raw_bytes = exc.read(MAX_BODY_BYTES)
        except Exception:
            raw_bytes = b""
        body_text = decode_body(raw_bytes, exc.headers)
        final_url = exc.geturl() if hasattr(exc, "geturl") else url
        return exc.code, str(exc.reason or ""), final_url, body_text


def _is_timeout_error(exc: Exception) -> bool:
    """Return True when the exception represents a socket/request timeout."""
    if isinstance(exc, (TimeoutError, socket.timeout)):
        return True
    if isinstance(exc, urllib.error.URLError):
        return isinstance(exc.reason, (TimeoutError, socket.timeout))
    return False


def format_network_error(exc: Exception, timeout_seconds: int) -> str:
    """Produce a concise, single-line diagnostic for connection/network errors."""
    if isinstance(exc, urllib.error.URLError):
        reason = exc.reason
        if isinstance(reason, (TimeoutError, socket.timeout)):
            return f"Connection timeout after {timeout_seconds}s"
        if isinstance(reason, ssl.SSLCertVerificationError):
            return f"TLS verification failed: {reason.verify_message}"
        if isinstance(reason, ssl.SSLError):
            return f"TLS handshake error: {reason}"
        if isinstance(reason, socket.gaierror):
            return f"DNS resolution failed: {reason}"
        return f"Network error: {reason}"
    if isinstance(exc, (TimeoutError, socket.timeout)):
        return f"Connection timeout after {timeout_seconds}s"
    return f"Connection error: {exc}"


def _try_asia_edge_probe(target: PortalTarget, timeout: int) -> tuple[str, int, int, str, str, bool] | None:
    """Delegate probe to ASIA_PROBE_URL (Supabase Edge Function) when configured."""
    asia_url = os.environ.get("ASIA_PROBE_URL", "").strip()
    if not asia_url or target.probe_region != "asia":
        return None

    headers = {"Content-Type": "application/json"}
    asia_key = os.environ.get("ASIA_PROBE_KEY", "").strip()
    if asia_key:
        headers["Authorization"] = f"Bearer {asia_key}"

    payload = json.dumps({"url": target.url, "timeout_ms": timeout * 1000}).encode("utf-8")
    req = urllib.request.Request(asia_url, data=payload, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout + 10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return (
            data.get("status", "INACTIVE"),
            int(data.get("http_code", 0)),
            int(data.get("latency_ms", 0)),
            str(data.get("final_url") or target.url),
            str(data.get("detail") or "Asia Edge probe"),
            bool(data.get("timed_out", False)),
        )
    except Exception:
        return None


def _single_attempt(
    target: PortalTarget,
    timeout: int,
    allow_tls_fallback: bool,
) -> tuple[str, int, int, str, str, bool]:
    """
    Execute one HTTP probe attempt.
    Returns (status, http_code, latency_ms, final_url, detail, timed_out).
    """
    asia_res = _try_asia_edge_probe(target, timeout=timeout)
    if asia_res is not None:
        return asia_res

    started = time.perf_counter()
    tls_note = ""

    try:
        http_code, reason, final_url, body_text = _execute_http_get(
            target.url, timeout=timeout, verify_tls=True
        )
    except urllib.error.URLError as exc:
        missing_intermediate = (
            isinstance(exc.reason, ssl.SSLCertVerificationError)
            and "unable to get local issuer certificate"
            in (exc.reason.verify_message or "").lower()
        )
        if isinstance(exc.reason, ssl.SSLError) and (allow_tls_fallback or missing_intermediate):
            tls_note = (
                "TLS intermediate chain incomplete"
                if missing_intermediate
                else "TLS cert unverified"
            )
            try:
                http_code, reason, final_url, body_text = _execute_http_get(
                    target.url, timeout=timeout, verify_tls=False
                )
            except Exception as fallback_exc:
                elapsed_ms = round((time.perf_counter() - started) * 1000)
                return (
                    "INACTIVE",
                    0,
                    elapsed_ms,
                    target.url,
                    format_network_error(fallback_exc, timeout),
                    _is_timeout_error(fallback_exc),
                )
        else:
            elapsed_ms = round((time.perf_counter() - started) * 1000)
            return (
                "INACTIVE",
                0,
                elapsed_ms,
                target.url,
                format_network_error(exc, timeout),
                _is_timeout_error(exc),
            )
    except (TimeoutError, socket.timeout, OSError, ssl.SSLError, ValueError) as exc:
        elapsed_ms = round((time.perf_counter() - started) * 1000)
        return (
            "INACTIVE",
            0,
            elapsed_ms,
            target.url,
            format_network_error(exc, timeout),
            _is_timeout_error(exc),
        )

    elapsed_ms = round((time.perf_counter() - started) * 1000)
    visible_text = extract_visible_text(body_text)
    status, detail = classify_response(
        http_code=http_code,
        visible_text=visible_text,
        reason=reason,
        note=tls_note,
    )
    return status, http_code, elapsed_ms, final_url, detail, False


def _stage_detail_note(stage_prefix: str, status: str, detail: str) -> str:
    """Append stage-specific context when a portal remains INACTIVE."""
    if status != "INACTIVE":
        return detail
    if stage_prefix == "retry_5m":
        return f"{detail} [Failed +5m retry — next check at +10m]"
    if stage_prefix == "retry_10m":
        return f"{detail} [Confirmed Completely Down after 2m, +5m, and +10m retries]"
    return detail


def probe_portal(
    target: PortalTarget,
    checked_at_ist: str,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    fallback_timeout: int = DEFAULT_FALLBACK_TIMEOUT_SECONDS,
    fallback_wait: int = DEFAULT_FALLBACK_WAIT_SECONDS,
    allow_tls_fallback: bool = False,
    stage_prefix: str = "initial",
) -> ProbeResult:
    """
    Probe a portal:
    - If MAINTENANCE or ACTIVE -> return immediately (no retry).
    - If INACTIVE on Wave 0 (does not open in 45s or fails):
      trigger 2-minute fallback wait (`fallback_2m`) before marking pending +5m/+10m retries.
    """
    status, http_code, latency_ms, final_url, detail, timed_out = _single_attempt(
        target, timeout=timeout, allow_tls_fallback=allow_tls_fallback
    )

    # Maintenance or Active requires no fallback/retry
    if status in ("ACTIVE", "MAINTENANCE"):
        if status == "ACTIVE" and latency_ms >= 30000:
            detail = f"{detail} (High latency: {latency_ms / 1000:.1f}s)"
        return ProbeResult(
            country=target.country,
            source_id=target.source_id,
            portal_name=target.portal_name,
            url=target.url,
            status=status,
            http_code=http_code,
            latency_ms=latency_ms,
            checked_at_ist=checked_at_ist,
            final_url=final_url,
            retry_stage=stage_prefix,
            detail=detail,
        )

    # In retry_5m / retry_10m waves, probe once with extended timeout
    if stage_prefix in ("retry_5m", "retry_10m"):
        return ProbeResult(
            country=target.country,
            source_id=target.source_id,
            portal_name=target.portal_name,
            url=target.url,
            status=status,
            http_code=http_code,
            latency_ms=latency_ms,
            checked_at_ist=checked_at_ist,
            final_url=final_url,
            retry_stage=stage_prefix,
            detail=_stage_detail_note(stage_prefix, status, detail),
        )

    # Initial wave (Wave 0): portal did not open -> 2-minute fallback wait
    if fallback_timeout <= 0:
        return ProbeResult(
            country=target.country,
            source_id=target.source_id,
            portal_name=target.portal_name,
            url=target.url,
            status=status,
            http_code=http_code,
            latency_ms=latency_ms,
            checked_at_ist=checked_at_ist,
            final_url=final_url,
            retry_stage=stage_prefix,
            detail=detail,
        )

    if not timed_out and fallback_wait > 0:
        time.sleep(fallback_wait)

    fb_status, fb_http_code, fb_latency_ms, fb_final_url, fb_detail, fb_timed_out = _single_attempt(
        target, timeout=fallback_timeout, allow_tls_fallback=allow_tls_fallback
    )

    trigger_reason = (
        f"after {timeout}s timeout"
        if timed_out
        else f"after {detail} + {fallback_wait}s wait"
    )
    if fb_timed_out:
        combined_detail = (
            f"Did not open in {timeout}s or {fallback_timeout}s (2m) fallback — retrying at +5m/+10m"
        )
    elif fb_status == "INACTIVE":
        combined_detail = f"{fb_detail} [Failed 2m fallback {trigger_reason} — retrying at +5m/+10m]"
    else:
        combined_detail = f"{fb_detail} [2m fallback {trigger_reason}]"

    return ProbeResult(
        country=target.country,
        source_id=target.source_id,
        portal_name=target.portal_name,
        url=target.url,
        status=fb_status,
        http_code=fb_http_code,
        latency_ms=fb_latency_ms,
        checked_at_ist=checked_at_ist,
        final_url=fb_final_url,
        retry_stage="fallback_2m",
        detail=combined_detail,
    )


def run_probes(
    targets: Iterable[PortalTarget],
    now_ist: datetime,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    fallback_timeout: int = DEFAULT_FALLBACK_TIMEOUT_SECONDS,
    fallback_wait: int = DEFAULT_FALLBACK_WAIT_SECONDS,
    max_workers: int = 8,
    allow_tls_fallback: bool = False,
    stage_prefix: str = "initial",
) -> dict[str, ProbeResult]:
    """Probe the given targets concurrently and return results keyed by source_id."""
    target_list = list(targets)
    if not target_list:
        return {}

    checked_at_ist = now_ist.strftime(TIMESTAMP_FORMAT)
    results_by_id: dict[str, ProbeResult] = {}

    with concurrent.futures.ThreadPoolExecutor(
        max_workers=min(max_workers, len(target_list))
    ) as executor:
        future_map = {
            executor.submit(
                probe_portal,
                portal,
                checked_at_ist,
                timeout,
                fallback_timeout,
                fallback_wait,
                allow_tls_fallback,
                stage_prefix,
            ): portal.source_id
            for portal in target_list
        }
        for future in concurrent.futures.as_completed(future_map):
            source_id = future_map[future]
            results_by_id[source_id] = future.result()

    return results_by_id


def read_latest_csv(path: Path) -> dict[str, ProbeResult]:
    """Load existing rows from latest_status.csv keyed by source_id."""
    existing: dict[str, ProbeResult] = {}
    if not path.exists():
        return existing

    with path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            sid = (row.get("source_id") or "").strip()
            if not sid:
                continue
            existing[sid] = ProbeResult(
                country=(row.get("country") or "").strip(),
                source_id=sid,
                portal_name=(row.get("portal_name") or "").strip(),
                url=(row.get("url") or "").strip(),
                status=(row.get("status") or "").strip(),
                http_code=int(row.get("http_code") or 0),
                latency_ms=int(row.get("latency_ms") or 0),
                checked_at_ist=(row.get("checked_at_ist") or "").strip(),
                final_url=(row.get("final_url") or "").strip(),
                retry_stage=(row.get("retry_stage") or "initial").strip(),
                detail=(row.get("detail") or "").strip(),
            )
    return existing


def write_latest_csv(path: Path, results: Iterable[ProbeResult]) -> None:
    """Write latest_status.csv atomically."""
    tmp_path = path.with_suffix(".csv.tmp")
    with tmp_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=LATEST_FIELDNAMES)
        writer.writeheader()
        for item in results:
            writer.writerow(
                {
                    "country": item.country,
                    "source_id": item.source_id,
                    "portal_name": item.portal_name,
                    "url": item.url,
                    "status": item.status,
                    "http_code": item.http_code,
                    "latency_ms": item.latency_ms,
                    "checked_at_ist": item.checked_at_ist,
                    "final_url": item.final_url,
                    "retry_stage": item.retry_stage,
                    "detail": item.detail,
                }
            )
    tmp_path.replace(path)


def parse_ist_timestamp(value: str) -> datetime | None:
    """Parse 'YYYY-MM-DD HH:MM IST' into an IST-aware datetime."""
    try:
        naive = datetime.strptime(value.strip(), TIMESTAMP_FORMAT)
        return naive.replace(tzinfo=IST)
    except ValueError:
        return None


def append_history_csv(
    path: Path,
    results: Iterable[ProbeResult],
    now_ist: datetime,
    retention_days: int = DEFAULT_RETENTION_DAYS,
) -> None:
    """Append current probe results to history.csv and prune entries older than retention_days."""
    cutoff = now_ist - timedelta(days=retention_days)
    retained_rows: list[dict[str, str | int]] = []

    if path.exists():
        with path.open("r", encoding="utf-8", newline="") as handle:
            reader = csv.DictReader(handle)
            for row in reader:
                ts = parse_ist_timestamp(row.get("checked_at_ist", ""))
                if ts is not None and ts >= cutoff:
                    retained_rows.append(
                        {
                            "checked_at_ist": row["checked_at_ist"],
                            "country": row["country"],
                            "source_id": row["source_id"],
                            "status": row["status"],
                            "http_code": row["http_code"],
                            "latency_ms": row["latency_ms"],
                            "retry_stage": row.get("retry_stage") or "initial",
                        }
                    )

    for item in results:
        retained_rows.append(
            {
                "checked_at_ist": item.checked_at_ist,
                "country": item.country,
                "source_id": item.source_id,
                "status": item.status,
                "http_code": item.http_code,
                "latency_ms": item.latency_ms,
                "retry_stage": item.retry_stage,
            }
        )

    tmp_path = path.with_suffix(".csv.tmp")
    with tmp_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=HISTORY_FIELDNAMES)
        writer.writeheader()
        writer.writerows(retained_rows)
    tmp_path.replace(path)


def write_markdown_summary(
    summary_path: Path,
    results: list[ProbeResult],
    checked_at_ist: str,
    heading_label: str,
) -> None:
    """Write a rich Markdown report (ideal for $GITHUB_STEP_SUMMARY)."""
    counts = {
        "ACTIVE": sum(1 for r in results if r.status == "ACTIVE"),
        "MAINTENANCE": sum(1 for r in results if r.status == "MAINTENANCE"),
        "INACTIVE": sum(1 for r in results if r.status == "INACTIVE"),
    }
    avg_latency = round(sum(r.latency_ms for r in results) / len(results)) if results else 0

    status_badge = {
        "ACTIVE": "🟢 ACTIVE",
        "MAINTENANCE": "🟡 MAINTENANCE",
        "INACTIVE": "🔴 INACTIVE",
    }

    lines = [
        f"## SEA Portal Uptime Check ({heading_label}) — `{checked_at_ist}`",
        "",
        (
            f"**Summary:** {counts['ACTIVE']}/{len(results)} Active | "
            f"{counts['MAINTENANCE']} Maintenance | "
            f"{counts['INACTIVE']} Completely Down | "
            f"Avg Latency: `{avg_latency} ms`"
        ),
        "",
        "| Country | Portal | Status | HTTP | Latency | Stage | Detail |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]

    for r in results:
        badge = status_badge.get(r.status, r.status)
        http_display = str(r.http_code) if r.http_code else "ERR"
        safe_detail = r.detail.replace("|", "\\|")
        lines.append(
            f"| {r.country} | [{r.portal_name}]({r.url}) | {badge} | "
            f"`{http_display}` | `{r.latency_ms} ms` | `{r.retry_stage}` | {safe_detail} |"
        )

    lines.append("")
    with summary_path.open("a", encoding="utf-8") as handle:
        handle.write("\n".join(lines))


def write_github_output(output_path: Path, full_results: list[ProbeResult]) -> None:
    """Emit workflow outputs so GitHub Actions knows whether down retries (+5m/+10m) are needed."""
    down_count = sum(1 for r in full_results if r.status == "INACTIVE")
    maint_count = sum(1 for r in full_results if r.status == "MAINTENANCE")
    needs_down_retry = "true" if down_count > 0 else "false"
    with output_path.open("a", encoding="utf-8") as handle:
        handle.write(f"needs_down_retry={needs_down_retry}\n")
        handle.write(f"down_count={down_count}\n")
        handle.write(f"maint_count={maint_count}\n")


def parse_retry_minutes(raw: str) -> list[int]:
    """Parse comma-separated retry delays in minutes (e.g. '5,10')."""
    if not raw.strip():
        return []
    return [int(part.strip()) for part in raw.split(",") if part.strip()]


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Check availability of 15 PHL & IDN government portals (3 statuses only)."
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("latest_status.csv"),
        help="Path to latest_status.csv (default: latest_status.csv)",
    )
    parser.add_argument(
        "--history",
        type=Path,
        default=Path("history.csv"),
        help="Path to history.csv (default: history.csv)",
    )
    parser.add_argument(
        "--retention-days",
        type=int,
        default=DEFAULT_RETENTION_DAYS,
        help="Days of probe history to retain in history.csv (default: 7)",
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=DEFAULT_TIMEOUT_SECONDS,
        help="Primary request timeout in seconds (default: 45)",
    )
    parser.add_argument(
        "--fallback-timeout",
        type=int,
        default=DEFAULT_FALLBACK_TIMEOUT_SECONDS,
        help="Extended timeout in seconds for 2m fallback wait (default: 120; 0 disables)",
    )
    parser.add_argument(
        "--fallback-wait",
        type=int,
        default=DEFAULT_FALLBACK_WAIT_SECONDS,
        help="Cooldown wait in seconds before retrying fast (<45s) failures (default: 120)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=8,
        help="Concurrent worker threads (default: 8)",
    )
    parser.add_argument(
        "--allow-tls-fallback",
        action="store_true",
        help="Retry without TLS verification if strict CA validation fails.",
    )
    parser.add_argument(
        "--retry-csv",
        type=Path,
        default=None,
        help="Existing latest_status.csv to filter portals for targeted retry waves.",
    )
    parser.add_argument(
        "--retry-statuses",
        type=str,
        default="INACTIVE",
        help="Comma-separated statuses to re-probe when --retry-csv is set (default: INACTIVE).",
    )
    parser.add_argument(
        "--retry-stage",
        type=str,
        default="initial",
        help="Stage label stored in retry_stage (e.g. initial, retry_5m, retry_10m).",
    )
    parser.add_argument(
        "--down-retries",
        type=str,
        default="",
        help="Optional local standalone retry delays in minutes for INACTIVE portals (e.g. '5,10').",
    )
    parser.add_argument(
        "--summary-file",
        type=Path,
        default=None,
        help="Optional Markdown summary output path (e.g. $GITHUB_STEP_SUMMARY).",
    )
    parser.add_argument(
        "--github-output",
        type=Path,
        default=None,
        help="Optional GitHub Actions output file path ($GITHUB_OUTPUT).",
    )
    return parser


def _execute_single_wave(
    args: argparse.Namespace,
    stage_label: str,
    only_statuses: set[str] | None,
) -> tuple[list[ProbeResult], list[ProbeResult]]:
    """
    Execute one probe wave.
    Returns (all_ordered_results, probed_results_in_this_wave).
    """
    now_ist = datetime.now(IST)
    source_csv = args.retry_csv if (only_statuses and args.retry_csv is not None) else args.output
    existing = read_latest_csv(source_csv)

    if only_statuses and existing:
        targets = [
            portal
            for portal in PORTALS
            if portal.source_id in existing and existing[portal.source_id].status in only_statuses
        ]
    else:
        targets = list(PORTALS)

    if not targets:
        ordered_existing = [existing[p.source_id] for p in PORTALS if p.source_id in existing]
        return ordered_existing, []

    probed_map = run_probes(
        targets=targets,
        now_ist=now_ist,
        timeout=args.timeout,
        fallback_timeout=args.fallback_timeout,
        fallback_wait=args.fallback_wait,
        max_workers=args.workers,
        allow_tls_fallback=args.allow_tls_fallback,
        stage_prefix=stage_label,
    )

    merged_map = dict(existing)
    merged_map.update(probed_map)

    all_ordered = [merged_map[p.source_id] for p in PORTALS if p.source_id in merged_map]
    probed_ordered = [probed_map[t.source_id] for t in targets]

    write_latest_csv(args.output, all_ordered)
    append_history_csv(
        args.history,
        probed_ordered,
        now_ist=now_ist,
        retention_days=args.retention_days,
    )

    checked_at_ist = now_ist.strftime(TIMESTAMP_FORMAT)
    if args.summary_file is not None:
        write_markdown_summary(args.summary_file, probed_ordered, checked_at_ist, stage_label)

    for r in probed_ordered:
        print(
            f"[{r.checked_at_ist}] {r.country} | {r.source_id:<40} | "
            f"{r.status:<12} | HTTP {r.http_code:<3} | {r.latency_ms:>6} ms | "
            f"{r.retry_stage:<12} | {r.detail}"
        )

    return all_ordered, probed_ordered


def main() -> int:
    args = build_arg_parser().parse_args()

    retry_statuses: set[str] | None = None
    if args.retry_csv is not None:
        retry_statuses = {
            s.strip().upper() for s in args.retry_statuses.split(",") if s.strip()
        }

    all_results, _ = _execute_single_wave(
        args=args,
        stage_label=args.retry_stage,
        only_statuses=retry_statuses,
    )

    # Optional standalone in-process down retry loop (e.g. --down-retries 5,10)
    for delay_mins in parse_retry_minutes(args.down_retries):
        down_targets = [r for r in all_results if r.status == "INACTIVE"]
        if not down_targets:
            break
        print(
            f"[Down Retry] {len(down_targets)} portal(s) failed to open; "
            f"sleeping {delay_mins} min(s) before retry_{delay_mins}m..."
        )
        time.sleep(delay_mins * 60)
        all_results, _ = _execute_single_wave(
            args=args,
            stage_label=f"retry_{delay_mins}m",
            only_statuses={"INACTIVE"},
        )

    if args.github_output is not None:
        write_github_output(args.github_output, all_results)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
