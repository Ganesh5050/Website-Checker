// Vercel Serverless Function: /api/probe?source_id=<id>
// Probes a single portal live from Vercel with incomplete-intermediate-TLS fallback
// matching monitor.py's exact behavior.

const http = require("http");
const https = require("https");
const zlib = require("zlib");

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
  "Accept-Encoding": "gzip, deflate",
  Connection: "keep-alive",
  "Upgrade-Insecure-Requests": "1",
};

const INCOMPLETE_CHAIN_CODES = new Set([
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "SELF_SIGNED_CERT_IN_CHAIN",
]);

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

function requestWithRedirects(targetUrl, timeoutMs, rejectUnauthorized, redirectsLeft = 8, cookieMap = new Map()) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const transport = parsed.protocol === "https:" ? https : http;
    const headers = { ...CHROME_124_HEADERS };
    if (cookieMap.size > 0) {
      headers.Cookie = Array.from(cookieMap.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
    }

    const req = transport.request(
      parsed,
      {
        method: "GET",
        headers,
        timeout: timeoutMs,
        rejectUnauthorized,
        insecureHTTPParser: true,
      },
      (resp) => {
        const setCookies = resp.headers["set-cookie"];
        if (Array.isArray(setCookies)) {
          for (const rawCookie of setCookies) {
            const pair = rawCookie.split(";")[0];
            const eqIdx = pair.indexOf("=");
            if (eqIdx > 0) {
              cookieMap.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
            }
          }
        }

        if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location && redirectsLeft > 0) {
          resp.resume();
          const nextUrl = new URL(resp.headers.location, parsed).href;
          requestWithRedirects(nextUrl, timeoutMs, rejectUnauthorized, redirectsLeft - 1, cookieMap)
            .then(resolve)
            .catch(reject);
          return;
        }

        const chunks = [];
        let total = 0;
        resp.on("data", (chunk) => {
          if (total < 512 * 1024) {
            chunks.push(chunk);
            total += chunk.length;
          }
        });
        resp.on("end", () => {
          let buf = Buffer.concat(chunks);
          const enc = String(resp.headers["content-encoding"] || "").toLowerCase();
          try {
            if (enc.includes("gzip")) buf = zlib.gunzipSync(buf);
            else if (enc.includes("deflate")) buf = zlib.inflateSync(buf);
          } catch {
            // Use raw buffer if decompression fails
          }
          resolve({
            statusCode: resp.statusCode || 0,
            statusMessage: resp.statusMessage || "",
            finalUrl: parsed.href,
            bodyText: buf.toString("utf8"),
          });
        });
      }
    );

    req.on("timeout", () => {
      const err = new Error("Connection timeout after 25s");
      err.code = "ETIMEDOUT";
      req.destroy(err);
    });
    req.on("error", reject);
    req.end();
  });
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
  let tlsNote = "";

  try {
    let result;
    try {
      result = await requestWithRedirects(target.url, 25000, true);
    } catch (err) {
      if (INCOMPLETE_CHAIN_CODES.has(err?.code)) {
        tlsNote = " (TLS intermediate chain incomplete)";
        result = await requestWithRedirects(target.url, 25000, false);
      } else {
        throw err;
      }
    }

    const latencyMs = Date.now() - started;
    const visible = extractVisibleText(result.bodyText);
    const matched = MAINTENANCE_PHRASES.find((p) => visible.includes(p));

    let status = "INACTIVE";
    let detail = `HTTP ${result.statusCode} ${result.statusMessage}`.trim() + tlsNote;

    if (matched) {
      status = "MAINTENANCE";
      detail = `Matched maintenance notice '${matched}' (HTTP ${result.statusCode})${tlsNote} — no retry`;
    } else if (result.statusCode >= 200 && result.statusCode < 300) {
      status = "ACTIVE";
      detail =
        latencyMs >= 30000
          ? `HTTP ${result.statusCode} OK (High latency)${tlsNote}`
          : `HTTP ${result.statusCode} OK${tlsNote}`;
    }

    return res.status(200).json({
      country: target.country,
      source_id: sourceId,
      portal_name: target.portal_name,
      url: target.url,
      status,
      http_code: result.statusCode,
      latency_ms: latencyMs,
      checked_at_ist: checkedAtIst,
      final_url: result.finalUrl,
      retry_stage: "manual",
      detail,
    });
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isTimeout = err?.code === "ETIMEDOUT";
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
      detail: isTimeout ? "Connection timeout after 25s" : `Network error: ${err?.message || String(err)}`,
    });
  }
};
