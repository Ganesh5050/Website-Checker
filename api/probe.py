"""Vercel Serverless Function: /api/probe?source_id=<id>
Probes a single portal live from Vercel without exposing any keys in the browser.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import monitor  # noqa: E402

PORTALS_MAP = {p.source_id: p for p in monitor.PORTALS}


class handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        query = parse_qs(urlparse(self.path).query)
        source_id = (query.get("source_id") or [""])[0].strip()
        target = PORTALS_MAP.get(source_id)

        if target is None:
            self._send_json(400, {"error": "Unknown source_id"})
            return

        now_ist = datetime.now(monitor.IST)
        checked_at_ist = now_ist.strftime(monitor.TIMESTAMP_FORMAT)
        res = monitor.probe_portal(
            target=target,
            checked_at_ist=checked_at_ist,
            timeout=25,
            fallback_timeout=0,
            stage_prefix="manual",
        )
        self._send_json(
            200,
            {
                "country": res.country,
                "source_id": res.source_id,
                "portal_name": res.portal_name,
                "url": res.url,
                "status": res.status,
                "http_code": res.http_code,
                "latency_ms": res.latency_ms,
                "checked_at_ist": res.checked_at_ist,
                "final_url": res.final_url,
                "retry_stage": res.retry_stage,
                "detail": res.detail,
            },
        )

    def _send_json(self, status_code: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
