# SEA Government Portal Availability Monitor (PHL & IDN)

Lightweight, 24/7 passive HTTP uptime & availability monitor for **15 Southeast Asian government portals** (10 Philippines, 5 Indonesia), powered by pure Python 3.10+ stdlib, GitHub Actions, and GitHub Pages.

## 3-Status Classification & Retry Logic
- **Strict IST Timestamps**: All logged timestamps are recorded in Indian Standard Time (`UTC+5:30`) formatted as `YYYY-MM-DD HH:MM IST`.
- **3 Statuses Only**:
  1. `ACTIVE` — Portal opens cleanly (`HTTP 2xx`) and has no maintenance notice.
  2. `MAINTENANCE` — Visible response text contains a maintenance phrase (`"down for maintenance"`, `"under maintenance"`, `"scheduled maintenance"`, `"system maintenance"`, `"pemeliharaan"`, etc.), regardless of HTTP code. **No retry mechanism runs for maintenance sites.**
  3. `INACTIVE` — **Completely Down**, decided only after a site fails to open across:
     - **Wave 0 (`45s` primary → `2m` fallback wait)**: If a portal does not open in 45 seconds (or errors), wait 2 minutes (`120s`) to see if it opens.
     - **Wave 1 (`+5m` retry)**: Re-probe unreachable portals 5 minutes later.
     - **Wave 2 (`+10m` final retry)**: Re-probe unreachable portals 10 minutes later; if still failing, confirm as Completely Down (`INACTIVE`).
- **30-Minute Sweep Cadence**: `.github/workflows/run_monitor.yml` runs every 30 minutes (`*/30 * * * *`) plus `workflow_dispatch` and `repository_dispatch` (`run-monitor`).

## Static Dashboard (`index.html`)
- Fetches `./latest_status.csv` and `./history.csv` directly from GitHub Pages (no CORS issues) and auto-polls every 60 seconds.
- Displays counts for Active, Maintenance, and Completely Down, retry stage badges (`30m Sweep`, `2m Fallback`, `Down Retry +5m`, `Down Retry +10m`), latency bars, 7-day uptime %, inline SVG sparklines, status transitions, CSV export, and dark/light theme.
