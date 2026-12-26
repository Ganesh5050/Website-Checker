// Vercel Serverless Function: /api/probe?source_id=<id>
// Probes a single portal live from Vercel with zero external dependencies.

const PORTALS = {
  verify_with_source_phl_ibig: {
    country: "PHL",
    portal_name: "Pag-IBIG Fund",
    url: "https://www.pagibigfundservices.com/virtualpagibig/OPF.aspx?PT=MC",
  },
  verify_with_source_phl_driving_license: {
    country: "PHL",
    portal_name: "LTO Portal",
    url: "https://portal.lto.gov.ph/ords/f?p=1200:HOME::",
  },
  verify_with_source_phl_business_name_search: {
    country: "PHL",
    portal_name: "DTI BNRS",
    url: "https://bnrs.dti.gov.ph/search",
  },
  verify_with_source_phl_prc: {
    country: "PHL",
    portal_name: "PRC Licensure",
    url: "https://verification.prc.gov.ph/",
  },
  verify_with_source_phl_sec: {
    country: "PHL",
    portal_name: "SEC Philippines",
    url: "https://checkwithsec.sec.gov.ph/",
  },
  verify_with_source_phl_sss: {
    country: "PHL",
    portal_name: "SSS Employer",
    url: "https://employer.sss.gov.ph/employer/rcscsp/pages/csp_web_index.jsp",
  },
  verify_with_source_phl_umid_sss: {
    country: "PHL",
    portal_name: "SSS Member / UMID",
    url: "https://member.sss.gov.ph/members/",
  },
  verify_with_source_phl_tin: {
    country: "PHL",
    portal_name: "BIR TIN (ORUS)",
    url: "https://orus.bir.gov.ph/",
  },
  verify_with_source_phl_philsys: {
    country: "PHL",
    portal_name: "PhilSys PSA eVerify",
    url: "https://verify.philsys.gov.ph/",
  },
  verify_with_source_phl_nbi: {
    country: "PHL",
    portal_name: "NBI Clearance",
    url: "https://clearance.nbi.gov.ph/",
  },
  verify_with_source_idn_nib: {
    country: "IDN",
    portal_name: "OSS RBA Business",
    url: "https://oss.go.id/",
  },
  verify_with_source_idn_skk: {
    country: "IDN",
    portal_name: "AHU Online Legal",
    url: "https://ahu.go.id/",
  },
  verify_with_source_idn_ktp: {
    country: "IDN",
    portal_name: "Dukcapil Identity",
    url: "https://dukcapil.kemendagri.go.id/",
  },
  verify_with_source_idn_npwp: {
    country: "IDN",
    portal_name: "DJP Online Tax",
    url: "https://djponline.pajak.go.id/",
  },
  verify_with_source_idn_court_record_check: {
    country: "IDN",
    portal_name: "Mahkamah Agung",
    url: "https://putusan3.mahkamahagung.go.id/",
  },
};

const MAINTENANCE_PHRASES = [
  "down for maintenance",
  "under maintenance",
  "scheduled maintenance",
  "system maintenance",
  "site maintenance",
  "website maintenance",
  "maintenance in progress",
  "pemeliharaan",
  "sedang dalam perbaikan",
];

const CHROME_124_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "sec-ch-ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Connection: "keep-alive",
  "Upgrade-Insecure-Requests": "1",
};

function formatIstNow() {
  const ist = new Date(Date.now() + 330 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(ist.getUTCDate()).padStart(2, "0");
  const hh = String(ist.getUTCHours()).padStart(2, "0");
  const min = String(ist.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min} IST`;
}

function extractVisibleText(html) {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const sourceId = String(req.query?.source_id || "").trim();
  const target = PORTALS[sourceId];

  if (!target) {
    return res.status(400).json({ error: "Unknown source_id" });
  }

  const checkedAtIst = formatIstNow();
  const started = Date.now();

  try {
    const resp = await fetch(target.url, {
      method: "GET",
      headers: CHROME_124_HEADERS,
      redirect: "follow",
      signal: AbortSignal.timeout(25000),
    });

    const rawText = await resp.text();
    const latencyMs = Date.now() - started;
    const visible = extractVisibleText(rawText.slice(0, 512 * 1024));
    const matched = MAINTENANCE_PHRASES.find((p) => visible.includes(p));

    let status = "INACTIVE";
    let detail = `HTTP ${resp.status} ${resp.statusText || ""}`.trim();

    if (matched) {
      status = "MAINTENANCE";
      detail = `Matched maintenance notice '${matched}' (HTTP ${resp.status}) — no retry`;
    } else if (resp.status >= 200 && resp.status < 300) {
      status = "ACTIVE";
      detail = latencyMs >= 30000 ? `HTTP ${resp.status} OK (High latency)` : `HTTP ${resp.status} OK`;
    }

    return res.status(200).json({
      country: target.country,
      source_id: sourceId,
      portal_name: target.portal_name,
      url: target.url,
      status,
      http_code: resp.status,
      latency_ms: latencyMs,
      checked_at_ist: checkedAtIst,
      final_url: resp.url || target.url,
      retry_stage: "manual",
      detail,
    });
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isTimeout = err?.name === "TimeoutError";
    return res.status(200).json({
      country: target.country,
      source_id: sourceId,
      portal_name: target.portal_name,
      url: target.url,
      status: "INACTIVE",
      http_code: 0,
      latency_ms: latencyMs,
      checked_at_ist: checkedAtIst,
      final_url: target.url,
      retry_stage: "manual",
      detail: isTimeout ? "Connection timeout after 25s" : `Network error: ${String(err)}`,
    });
  }
}
