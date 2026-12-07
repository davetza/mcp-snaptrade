import { OAuthProvider } from "@cloudflare/workers-oauth-provider";

import type { Env } from "./env.js";
import defaultHandler from "./oauth/authorize.js";
import mcpHandler from "./mcp/handler.js";
import { consoleLogger } from "./log.js";

/**
 * Composition root for the OAuth 2.1 protected SnapTrade MCP server.
 *
 * The library owns:
 *   - GET  /.well-known/oauth-authorization-server  (RFC 8414)
 *   - GET  /.well-known/oauth-protected-resource    (RFC 9728)
 *   - POST /oauth/token                              (token issuance + refresh)
 *   - POST /oauth/register                           (RFC 7591 DCR)
 *
 * We own (via `defaultHandler`):
 *   - GET  /authorize?admin=...                      (consent screen, admin-gated)
 *   - POST /authorize?admin=...                      (complete consent, admin-gated)
 *   - GET  /connected                                (SnapTrade Connection Portal landing)
 *   - GET  /                                         (public health check)
 *
 * The library matches `apiRoute` first; anything starting with /mcp goes
 * directly to mcpHandler.fetch() with a validated AuthInfo + props.
 * Everything else falls through to defaultHandler.
 *
 * Security posture inherited from freeagent-mcp ADR-033 (verbatim):
 *   - allowPlainPKCE: false  -> S256 PKCE required (RFC 7636)
 *   - accessTokenTTL: 3600   -> 1 hour access tokens
 *   - refresh tokens auto-rotate via library's two-token sliding window
 *   - Static bearer auth never offered; OAuth is the only auth surface
 *   - DCR endpoint is wrapped in a 10/min/IP rate limit (DCR_RATELIMIT binding)
 *
 * Compared to FreeAgent, this server's scope name is `snaptrade.read` and
 * there is no inner OAuth callback to host - SnapTrade upstream auth is
 * stateless HMAC signing.
 */
const provider = new OAuthProvider({
  apiRoute: "/mcp",
  apiHandler: mcpHandler,
  defaultHandler: { fetch: (req, env, ctx) => defaultHandler.fetch(req, env, ctx) },

  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",

  scopesSupported: ["snaptrade.read"],
  allowImplicitFlow: false,
  allowPlainPKCE: false,
  disallowPublicClientRegistration: false,

  accessTokenTTL: 3600,
  refreshTokenTTL: 365 * 24 * 3600, // 365d (was 30d) — match freeagent/hmrc; avoid lapse from disuse
  clientRegistrationTTL: 90 * 24 * 3600,
});

/**
 * Top-level fetch handler - wraps the OAuthProvider to insert a rate limit
 * on POST /oauth/register before the library handles it.
 *
 * DCR is unauthenticated by spec (RFC 7591); without a rate limit, a single
 * attacker can flood OAUTH_KV with junk client registrations. The library
 * doesn't expose a pre-handler hook for /register, so we intercept here.
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/oauth/register") {
      const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
      try {
        const { success } = await env.DCR_RATELIMIT.limit({ key: ip });
        if (!success) {
          consoleLogger.warn(`/oauth/register rate-limited for ip=${ip}`);
          return new Response(
            JSON.stringify({
              error: "rate_limit_exceeded",
              error_description: "Too many registration requests. Wait 60s.",
            }),
            {
              status: 429,
              headers: { "Content-Type": "application/json", "Retry-After": "60" },
            },
          );
        }
      } catch (err) {
        consoleLogger.error(
          `DCR_RATELIMIT error (failing open): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const response = await provider.fetch(request, env, ctx);

    const headers = new Headers(response.headers);
    headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
    headers.set("X-Content-Type-Options", "nosniff");
    if (!headers.has("Referrer-Policy")) {
      headers.set("Referrer-Policy", "no-referrer");
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
