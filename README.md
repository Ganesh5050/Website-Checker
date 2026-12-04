# SEA Government Portal Availability Monitor (PHL & IDN)

Lightweight, 24/7 passive HTTP uptime & availability monitor for **15 Southeast Asian government portals** (10 Philippines, 5 Indonesia), powered by pure Python 3.10+ stdlib, GitHub Actions, Google Sheets Apps Script, and Vercel / GitHub Pages.

## 3-Status Classification & Retry Logic
- **Strict IST Timestamps**: All logged timestamps are recorded in Indian Standard Time (`UTC+5:30`) formatted as `YYYY-MM-DD HH:MM IST`.
- **3 Statuses Only**:
  1. `ACTIVE` — Portal opens cleanly (`HTTP 2xx`) and has no maintenance notice.
  2. `MAINTENANCE` — Visible response text contains a maintenance phrase (`"down for maintenance"`, `"under maintenance"`, `"scheduled maintenance"`, `"system maintenance"`, `"pemeliharaan"`, etc.), regardless of HTTP code. **No retry runs for maintenance sites.**
  3. `INACTIVE` — **Completely Down**, decided only after a site fails to open across:
     - **Wave 0 (`45s` primary → `2m` fallback wait)**
     - **Wave 1 (`+5m` retry)**
     - **Wave 2 (`+10m` final retry)**

## Google Sheets Scheduler & Live Mirror (`google-apps-script/Code.gs`)
Because GitHub's native `*/30` cron schedule can be throttled or skipped on free repos, use the included Google Sheets Apps Script to run reliably every 30 minutes for free **and** mirror live portal statuses into Google Sheets:

1. Create a new Google Sheet → **Extensions → Apps Script**.
2. Copy the contents of `google-apps-script/Code.gs` into `Code.gs` and save.
3. Reload the Google Sheet. A new **`SEA Monitor`** menu appears in the toolbar.
4. Click **SEA Monitor → Configure Repo & Token**:
   - Enter `owner/repo` (currently `Ganesh5050/Website-Checker`).
   - Paste a Fine-Grained GitHub PAT scoped **only** to that repo with **Contents: Read & write** and **Actions: Read & write**.
5. Click **SEA Monitor → Enable 30-Min Automation**:
   - Triggers GitHub Actions (`repository_dispatch: run-monitor`) every **30 minutes**.
   - Syncs `latest_status.csv` into the **`Latest Status`** tab every **15 minutes** (with color-coded status cells) and logs every trigger in **`Scheduler Log`** (IST).

## Vercel + GitHub Pages Dashboard (`index.html`)
- On **GitHub Pages** (`*.github.io`), `index.html` fetches `./latest_status.csv` and `./history.csv` directly from the same origin.
- On **Vercel** (`*.vercel.app`), `index.html` automatically fetches live CSVs from `raw.githubusercontent.com/<owner>/<repo>/main/...` (or the GitHub Contents API if a PAT is saved in **Run All Sites Now**), so data stays updated without triggering unnecessary Vercel rebuilds.
- Override target repository anytime via query parameter: `https://<your-vercel-app>.vercel.app/?repo=company-org/repo-name`.

## Migrating to Company Email / Workspace Later
1. Import or clone this repository into your company GitHub organization/account (keep it **private** if internal naming is sensitive, and consider renaming `source_id` strings in `monitor.py` if needed).
2. Enable **Settings → Actions → General → Workflow permissions → Read and write permissions** on the new repo.
3. Deploy the new repo on company Vercel (or enable GitHub Pages) and update `DEFAULT_REPO_SLUG` in `index.html` (or use `?repo=company-org/new-repo`).
4. Open Google Sheets under your **company email**, paste `google-apps-script/Code.gs`, run **SEA Monitor → Configure Repo & Token** with the company repo + PAT, and click **Enable 30-Min Automation**.
