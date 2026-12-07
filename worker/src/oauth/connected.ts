/**
 * GET /connected — static landing page SnapTrade redirects the user's browser
 * to AFTER they complete Connection Portal linkage.
 *
 * No callback processing happens here — SnapTrade already updated its side
 * (the broker connection now exists under our userId/userSecret), and our
 * Worker picks it up implicitly on the next /mcp tool call via the standard
 * `/listBrokerageAuthorizations` / `/listUserAccounts` reads.
 *
 * The page is intentionally minimal and uncacheable. It also returns no
 * sensitive material — if a curious operator shares the URL, all that leaks
 * is "someone linked a broker on this MCP at some point."
 */

const PAGE_STYLE =
  "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; padding: 40px; text-align: center; max-width: 600px; margin: 0 auto;";

export function connectedPage(): Response {
  const body = `<!doctype html>
<html><body style="${PAGE_STYLE}">
<h1 style="color: #22c55e;">&#10003; Broker linked</h1>
<p>SnapTrade has finished linking your broker. You can close this tab and return to your Claude session.</p>
<p style="color: #666; font-size: 13px; margin-top: 32px;">If a tool call still returns "connection_broken" within the next minute, give SnapTrade up to ~30 seconds to propagate the new connection internally before re-running.</p>
</body></html>`;
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'self'; script-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}
