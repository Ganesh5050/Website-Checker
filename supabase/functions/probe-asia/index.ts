// Supabase Edge Function: probe-asia
// Deploy with: supabase functions deploy probe-asia --no-verify-jwt
// Probes a single government portal URL from the Supabase project's Asian region.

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

const CHROME_124_HEADERS: Record<string, string> = {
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

function extractVisibleText(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "POST required" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  let body: { url?: string; timeout_ms?: number };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const targetUrl = (body.url || "").trim();
  const timeoutMs = Math.min(Math.max(Number(body.timeout_ms || 45000), 5000), 150000);
  if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
    return new Response(JSON.stringify({ error: "Invalid url" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const started = performance.now();
  try {
    const resp = await fetch(targetUrl, {
      method: "GET",
      headers: CHROME_124_HEADERS,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const rawText = await resp.text();
    const latencyMs = Math.round(performance.now() - started);
    const visible = extractVisibleText(rawText.slice(0, 512 * 1024));
    const matched = MAINTENANCE_PHRASES.find((p) => visible.includes(p));

    if (matched) {
      return Response.json({
        status: "MAINTENANCE",
        http_code: resp.status,
        latency_ms: latencyMs,
        final_url: resp.url || targetUrl,
        detail: `Matched maintenance notice '${matched}' (HTTP ${resp.status}) [Asia Edge] — no retry`,
      });
    }

    if (resp.status >= 200 && resp.status < 300) {
      return Response.json({
        status: "ACTIVE",
        http_code: resp.status,
        latency_ms: latencyMs,
        final_url: resp.url || targetUrl,
        detail: `HTTP ${resp.status} OK [Asia Edge]`,
      });
    }

    return Response.json({
      status: "INACTIVE",
      http_code: resp.status,
      latency_ms: latencyMs,
      final_url: resp.url || targetUrl,
      detail: `HTTP ${resp.status} ${resp.statusText || ""} [Asia Edge]`.trim(),
    });
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const isTimeout = err instanceof DOMException && err.name === "TimeoutError";
    return Response.json({
      status: "INACTIVE",
      http_code: 0,
      latency_ms: latencyMs,
      final_url: targetUrl,
      timed_out: isTimeout,
      detail: isTimeout
        ? `Connection timeout after ${Math.round(timeoutMs / 1000)}s [Asia Edge]`
        : `Network error: ${String(err)} [Asia Edge]`,
    });
  }
});
