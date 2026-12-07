import { Hono } from "hono";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

import type { Env } from "../env.js";
import { errorPage } from "../html.js";
import { consoleLogger } from "../log.js";

import { adminRequiredPage, consentPage } from "./consent.js";
import { checkAdminSecret, redactAdminParam } from "./adminGate.js";
import { connectedPage } from "./connected.js";

/**
 * defaultHandler for @cloudflare/workers-oauth-provider.
 *
 * The library routes:
 *   - GET  /authorize          → consent screen (admin-gated)
 *   - POST /authorize          → completeAuthorization (admin-gated)
 *   - GET  /connected          → SnapTrade Connection Portal redirect target (public)
 *   - Anything else            → 404 from this handler
 *
 * The library itself owns:
 *   - GET  /.well-known/oauth-authorization-server
 *   - GET  /.well-known/oauth-protected-resource
 *   - POST /oauth/token  (or whichever URL is configured)
 *   - POST /oauth/register
 *
 * Anything matching `apiRoute` (/mcp) bypasses this handler entirely.
 *
 * Compared to FreeAgent's authorize.ts: the `/oauth/freeagent/callback`
 * route is GONE — SnapTrade authentication is stateless HMAC signing, with
 * no inner OAuth dance to host. /connected replaces it as a static landing
 * page for SnapTrade Connection Portal's `customRedirect`.
 */

interface ExtendedEnv extends Env {
  OAUTH_PROVIDER: OAuthHelpers;
}

const app = new Hono<{ Bindings: ExtendedEnv }>();

// ============================================================
// GET /authorize — render consent screen (admin-gated)
// ============================================================
app.get("/authorize", async (c) => {
  const url = new URL(c.req.url);
  const adminProvided = url.searchParams.get("admin");
  const adminCorrect = checkAdminSecret(adminProvided, c.env.ADMIN_SECRET);

  consoleLogger.info(
    `GET /authorize from ${c.req.header("cf-connecting-ip") ?? "?"} url=${redactAdminParam(c.req.url)}`,
  );

  if (!adminCorrect) {
    return adminRequiredPage(c.req.url);
  }

  let authRequest;
  try {
    authRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    consoleLogger.warn(`parseAuthRequest failed: ${redactAdminParam(message)}`);
    return errorPage(
      400,
      "Invalid OAuth Request",
      "The OAuth authorization request could not be parsed. Re-initiate from your MCP client.",
    );
  }

  const client = await c.env.OAUTH_PROVIDER.lookupClient(authRequest.clientId);
  if (!client) {
    return errorPage(
      400,
      "Unknown Client",
      `No registered OAuth client with id ${authRequest.clientId}.`,
    );
  }

  return consentPage({
    client,
    scope: authRequest.scope ?? [],
    adminSecret: adminProvided!,
    requestUrl: c.req.url,
  });
});

// ============================================================
// POST /authorize — complete consent (admin-gated)
// ============================================================
app.post("/authorize", async (c) => {
  const form = await c.req.formData().catch(() => new FormData());
  const adminFromForm = (form.get("admin") as string | null) ?? null;
  const adminFromQuery = new URL(c.req.url).searchParams.get("admin");
  const adminProvided = adminFromForm ?? adminFromQuery;
  const adminCorrect = checkAdminSecret(adminProvided, c.env.ADMIN_SECRET);

  if (!adminCorrect) {
    consoleLogger.warn(`POST /authorize without valid admin secret — refused`);
    return adminRequiredPage(c.req.url);
  }

  let authRequest;
  try {
    authRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    consoleLogger.warn(`POST parseAuthRequest failed: ${redactAdminParam(message)}`);
    return errorPage(
      400,
      "Invalid OAuth Request",
      "The OAuth authorization request could not be parsed. Re-initiate from your MCP client.",
    );
  }

  // Single-tenant: all approved clients bind to the same SnapTrade userSecret
  // tuple. userId is constant; props carry no per-client variation at v0.1.
  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    request: authRequest,
    userId: "david",
    metadata: {
      issued_at: new Date().toISOString(),
      client_name: (await c.env.OAUTH_PROVIDER.lookupClient(authRequest.clientId))?.clientName,
    },
    scope: authRequest.scope ?? ["snaptrade.read"],
    props: { tenant: "david" },
  });

  consoleLogger.info(
    `Consent approved for client=${authRequest.clientId} → redirecting to ${new URL(redirectTo).origin}/...`,
  );

  return Response.redirect(redirectTo, 302);
});

// ============================================================
// GET /connected — SnapTrade Connection Portal redirect target
// ============================================================
app.get("/connected", () => connectedPage());

// ============================================================
// Health check — public, no auth
// ============================================================
app.get("/", (c) =>
  c.text(
    "snaptrade-mcp (OAuth 2.1 protected)\n" +
      "Endpoints:\n" +
      "  POST /mcp                                  — MCP Streamable HTTP (requires OAuth bearer)\n" +
      "  GET  /authorize?admin=...                  — Consent screen (admin-gated)\n" +
      "  POST /authorize?admin=...                  — Approve client (admin-gated)\n" +
      "  GET  /connected                            — SnapTrade Connection Portal landing\n" +
      "  GET  /.well-known/oauth-authorization-server — RFC 8414 metadata (library)\n" +
      "  GET  /.well-known/oauth-protected-resource — RFC 9728 metadata (library)\n" +
      "  POST /oauth/token                          — Token endpoint (library)\n" +
      "  POST /oauth/register                       — Dynamic Client Registration (library)\n",
    200,
  ),
);

// 404 for any other path
app.all("*", (c) => c.text("Not found", 404));

export default app;
