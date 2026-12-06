/**
 * SEA Government Portal Monitor — Google Sheets Scheduler & Live Mirror
 *
 * Setup:
 * 1. Open Google Sheets (personal or company Google Workspace) -> Extensions -> Apps Script.
 * 2. Paste this file into Code.gs and save.
 * 3. Reload the Google Sheet, then click "SEA Monitor -> Configure Repo & Token".
 * 4. Click "SEA Monitor -> Enable 30-Min Automation" to start forever-free scheduling.
 *
 * Uses ~144 UrlFetchApp calls/day out of 20,000/day (Gmail) or 100,000/day (Workspace).
 * All log timestamps are strictly formatted in IST (Asia/Kolkata).
 */

const DEFAULT_REPO_SLUG = "Ganesh5050/Website-Checker";
const DEFAULT_BRANCH = "main";
const DISPATCH_EVENT_TYPE = "run-monitor";
const MAX_LOG_ROWS = 200;

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("SEA Monitor")
    .addItem("▶ Run All Sites Now (GitHub Actions)", "triggerAndLogManual")
    .addItem("↻ Sync Latest Status to Sheet", "syncLatestCsvToSheet")
    .addSeparator()
    .addItem("⏱ Enable 30-Min Automation", "setup30MinTriggers")
    .addItem("⏹ Pause Automation", "removeAllMonitorTriggers")
    .addSeparator()
    .addItem("⚙ Configure Repo & Token", "configureSettingsPrompt")
    .addToUi();
}

function getConfig_() {
  const props = PropertiesService.getScriptProperties();
  return {
    repoSlug: (props.getProperty("REPO_SLUG") || DEFAULT_REPO_SLUG).trim(),
    branch: (props.getProperty("BRANCH") || DEFAULT_BRANCH).trim(),
    ghPat: (props.getProperty("GH_PAT") || "").trim(),
  };
}

function formatIstNow_() {
  return Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd HH:mm 'IST'");
}

function configureSettingsPrompt() {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const current = getConfig_();

  const repoResp = ui.prompt(
    "Step 1/2: GitHub Repository (owner/repo)",
    "Current: " + current.repoSlug + "\nEnter owner/repo (e.g. Ganesh5050/Website-Checker or your company org/repo):",
    ui.ButtonSet.OK_CANCEL
  );
  if (repoResp.getSelectedButton() !== ui.Button.OK) return;
  const newRepo = repoResp.getResponseText().trim() || current.repoSlug;

  const patResp = ui.prompt(
    "Step 2/2: GitHub Fine-Grained PAT",
    "Required permissions on " + newRepo + ": Contents (Read & write) + Actions (Read & write).\nLeave blank to keep existing token:",
    ui.ButtonSet.OK_CANCEL
  );
  if (patResp.getSelectedButton() !== ui.Button.OK) return;
  const newPat = patResp.getResponseText().trim();

  props.setProperty("REPO_SLUG", newRepo);
  props.setProperty("BRANCH", DEFAULT_BRANCH);
  if (newPat) {
    props.setProperty("GH_PAT", newPat);
  }

  ui.alert("Saved configuration for " + newRepo + ". Next, click 'SEA Monitor -> Enable 30-Min Automation'.");
}

function triggerGitHubMonitor() {
  return dispatchMonitor_("scheduled_30m");
}

function triggerAndLogManual() {
  const result = dispatchMonitor_("manual_sheet");
  SpreadsheetApp.getUi().alert(result);
}

function dispatchMonitor_(sourceLabel) {
  const cfg = getConfig_();
  const nowIst = formatIstNow_();

  if (!cfg.ghPat) {
    const msg = "Missing GH_PAT in Script Properties. Run 'SEA Monitor -> Configure Repo & Token' first.";
    appendSchedulerLog_(nowIst, sourceLabel, cfg.repoSlug, "ERROR", msg);
    return msg;
  }

  const url = "https://api.github.com/repos/" + cfg.repoSlug + "/dispatches";
  const resp = UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "application/json",
    muteHttpExceptions: true,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + cfg.ghPat,
      "User-Agent": "SEA-Portal-Monitor-GAS",
    },
    payload: JSON.stringify({ event_type: DISPATCH_EVENT_TYPE }),
  });

  const code = resp.getResponseCode();
  if (code === 204 || (code >= 200 && code < 300)) {
    const okMsg = "Dispatched '" + DISPATCH_EVENT_TYPE + "' (HTTP " + code + "). Sheet will mirror results on next sync.";
    appendSchedulerLog_(nowIst, sourceLabel, cfg.repoSlug, "OK", okMsg);
    return okMsg;
  }

  const errMsg = "GitHub API HTTP " + code + ": " + resp.getContentText().slice(0, 200);
  appendSchedulerLog_(nowIst, sourceLabel, cfg.repoSlug, "ERROR", errMsg);
  return errMsg;
}

function syncLatestCsvToSheet() {
  const cfg = getConfig_();
  const nowIst = formatIstNow_();
  let csvText = "";

  if (cfg.ghPat) {
    const apiUrl =
      "https://api.github.com/repos/" +
      cfg.repoSlug +
      "/contents/latest_status.csv?ref=" +
      encodeURIComponent(cfg.branch);
    const apiResp = UrlFetchApp.fetch(apiUrl, {
      method: "get",
      muteHttpExceptions: true,
      headers: {
        Accept: "application/vnd.github.raw+json",
        Authorization: "Bearer " + cfg.ghPat,
        "User-Agent": "SEA-Portal-Monitor-GAS",
      },
    });
    if (apiResp.getResponseCode() === 200) {
      csvText = apiResp.getContentText();
    }
  }

  if (!csvText) {
    const rawUrl =
      "https://raw.githubusercontent.com/" +
      cfg.repoSlug +
      "/" +
      encodeURIComponent(cfg.branch) +
      "/latest_status.csv?_t=" +
      Date.now();
    const rawResp = UrlFetchApp.fetch(rawUrl, { method: "get", muteHttpExceptions: true });
    if (rawResp.getResponseCode() !== 200) {
      appendSchedulerLog_(
        nowIst,
        "sync_sheet",
        cfg.repoSlug,
        "ERROR",
        "Failed to fetch latest_status.csv (HTTP " + rawResp.getResponseCode() + ")"
      );
      return;
    }
    csvText = rawResp.getContentText();
  }

  const rows = Utilities.parseCsv(csvText);
  if (!rows || rows.length === 0) return;

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getOrCreateSheet_(ss, "Latest Status");
  sheet.clearContents();
  sheet.clearFormats();
  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  sheet.setFrozenRows(1);

  const headerRange = sheet.getRange(1, 1, 1, rows[0].length);
  headerRange.setFontWeight("bold").setBackground("#f5f6f8");

  const statusCol = rows[0].indexOf("status") + 1;
  if (statusCol > 0 && rows.length > 1) {
    for (let r = 2; r <= rows.length; r++) {
      const val = String(rows[r - 1][statusCol - 1] || "").trim();
      const cell = sheet.getRange(r, statusCol);
      if (val === "ACTIVE") {
        cell.setBackground("#ecfdf5").setFontColor("#059669").setFontWeight("bold");
      } else if (val === "MAINTENANCE") {
        cell.setBackground("#fffbeb").setFontColor("#b45309").setFontWeight("bold");
      } else if (val === "INACTIVE") {
        cell.setBackground("#fef3f2").setFontColor("#d92d20").setFontWeight("bold");
      }
    }
  }

  sheet.autoResizeColumns(1, rows[0].length);
  syncDowntimeLogSheet_(ss, cfg, rows);
  appendSchedulerLog_(nowIst, "sync_sheet", cfg.repoSlug, "OK", "Synced " + (rows.length - 1) + " portals");
}

function fetchRepoCsv_(cfg, filename) {
  if (cfg.ghPat) {
    const apiUrl =
      "https://api.github.com/repos/" +
      cfg.repoSlug +
      "/contents/" +
      filename +
      "?ref=" +
      encodeURIComponent(cfg.branch);
    const apiResp = UrlFetchApp.fetch(apiUrl, {
      method: "get",
      muteHttpExceptions: true,
      headers: {
        Accept: "application/vnd.github.raw+json",
        Authorization: "Bearer " + cfg.ghPat,
        "User-Agent": "SEA-Portal-Monitor-GAS",
      },
    });
    if (apiResp.getResponseCode() === 200) {
      return apiResp.getContentText();
    }
  }
  const rawUrl =
    "https://raw.githubusercontent.com/" +
    cfg.repoSlug +
    "/" +
    encodeURIComponent(cfg.branch) +
    "/" +
    filename +
    "?_t=" +
    Date.now();
  const rawResp = UrlFetchApp.fetch(rawUrl, { method: "get", muteHttpExceptions: true });
  return rawResp.getResponseCode() === 200 ? rawResp.getContentText() : "";
}

function parseIstDateMs_(istStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) IST$/.exec(String(istStr || "").trim());
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 330 * 60 * 1000;
}

function formatDurationIst_(startIst, endIst) {
  const sMs = parseIstDateMs_(startIst);
  const eMs = endIst === "Ongoing" ? Date.now() : parseIstDateMs_(endIst);
  if (sMs === null || eMs === null) return "—";
  const mins = Math.max(0, Math.round((eMs - sMs) / 60000));
  if (mins < 60) return mins + "m";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? h + "h " + m + "m" : h + "h";
}

function syncDowntimeLogSheet_(ss, cfg, latestRows) {
  const histText = fetchRepoCsv_(cfg, "history.csv");
  if (!histText) return;
  const histRows = Utilities.parseCsv(histText);
  if (!histRows || histRows.length < 2) return;

  const portalNames = {};
  if (latestRows && latestRows.length > 1) {
    const sidIdx = latestRows[0].indexOf("source_id");
    const nameIdx = latestRows[0].indexOf("portal_name");
    for (let i = 1; i < latestRows.length; i++) {
      portalNames[latestRows[i][sidIdx]] = latestRows[i][nameIdx];
    }
  }

  const hHead = histRows[0];
  const tsIdx = hHead.indexOf("checked_at_ist");
  const cIdx = hHead.indexOf("country");
  const sIdx = hHead.indexOf("source_id");
  const stIdx = hHead.indexOf("status");

  const bySource = {};
  for (let i = 1; i < histRows.length; i++) {
    const r = histRows[i];
    const sid = r[sIdx];
    if (!sid) continue;
    if (!bySource[sid]) bySource[sid] = [];
    bySource[sid].push({
      ts: r[tsIdx],
      country: r[cIdx],
      status: r[stIdx],
    });
  }

  const incidents = [];
  Object.keys(bySource).forEach(function (sid) {
    let open = null;
    bySource[sid].forEach(function (s) {
      if (s.status === "INACTIVE") {
        if (!open) {
          open = {
            country: s.country,
            portal: portalNames[sid] || sid,
            sid: sid,
            started: s.ts,
            ended: "Ongoing",
            state: "Ongoing",
          };
        }
      } else if (open) {
        open.ended = s.ts;
        open.state = "Resolved";
        incidents.push(open);
        open = null;
      }
    });
    if (open) incidents.push(open);
  });

  incidents.sort(function (a, b) {
    return b.started.localeCompare(a.started);
  });

  const out = [
    ["Country", "Portal Name", "Source ID", "Downtime Started (IST)", "Downtime Completed (IST)", "Duration", "State"]
  ];
  incidents.forEach(function (inc) {
    out.push([
      inc.country,
      inc.portal,
      inc.sid,
      inc.started,
      inc.ended,
      formatDurationIst_(inc.started, inc.ended),
      inc.state,
    ]);
  });

  const downSheet = getOrCreateSheet_(ss, "Downtime Log");
  downSheet.clearContents();
  downSheet.clearFormats();
  downSheet.getRange(1, 1, out.length, out[0].length).setValues(out);
  downSheet.setFrozenRows(1);
  downSheet.getRange(1, 1, 1, out[0].length).setFontWeight("bold").setBackground("#f5f6f8");

  for (let r = 2; r <= out.length; r++) {
    const stateCell = downSheet.getRange(r, 7);
    if (out[r - 1][6] === "Ongoing") {
      stateCell.setBackground("#fef3f2").setFontColor("#d92d20").setFontWeight("bold");
    } else {
      stateCell.setBackground("#ecfdf5").setFontColor("#059669").setFontWeight("bold");
    }
  }
  downSheet.autoResizeColumns(1, out[0].length);
}

function setup30MinTriggers() {
  removeAllMonitorTriggers(true);

  ScriptApp.newTrigger("triggerGitHubMonitor")
    .timeBased()
    .everyMinutes(30)
    .create();

  ScriptApp.newTrigger("syncLatestCsvToSheet")
    .timeBased()
    .everyMinutes(15)
    .create();

  syncLatestCsvToSheet();
  appendSchedulerLog_(
    formatIstNow_(),
    "setup_triggers",
    getConfig_().repoSlug,
    "OK",
    "Enabled 30-min GitHub trigger + 15-min Sheet sync"
  );

  SpreadsheetApp.getUi().alert(
    "Automation enabled!\n• GitHub Actions monitor triggers every 30 minutes.\n• 'Latest Status' tab syncs every 15 minutes."
  );
}

function removeAllMonitorTriggers(silent) {
  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    const fn = triggers[i].getHandlerFunction();
    if (fn === "triggerGitHubMonitor" || fn === "syncLatestCsvToSheet") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  if (!silent) {
    appendSchedulerLog_(formatIstNow_(), "pause_triggers", getConfig_().repoSlug, "OK", "Automation paused");
    SpreadsheetApp.getUi().alert("All SEA Monitor triggers have been paused.");
  }
}

function appendSchedulerLog_(tsIst, source, repoSlug, result, message) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getOrCreateSheet_(ss, "Scheduler Log");

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["timestamp_ist", "source", "repository", "result", "message"]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 5).setFontWeight("bold").setBackground("#f5f6f8");
  }

  sheet.insertRowAfter(1);
  sheet.getRange(2, 1, 1, 5).setValues([[tsIst, source, repoSlug, result, message]]);

  if (sheet.getLastRow() > MAX_LOG_ROWS + 1) {
    sheet.deleteRows(MAX_LOG_ROWS + 2, sheet.getLastRow() - (MAX_LOG_ROWS + 1));
  }
}

function getOrCreateSheet_(ss, name) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  return sheet;
}
