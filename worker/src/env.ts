/**
 * Bindings exposed on the Worker's `env` object. All non-public values are
 * Wrangler secrets (set via `wrangler secret put`); the public host is a
 * `[vars]` entry in wrangler.toml.
 */
export interface Env {
  /**
   * KV namespace REQUIRED by @cloudflare/workers-oauth-provider. Holds
   * issued access tokens, refresh tokens, registered clients, PKCE state.
   * The library expects exactly this binding name.
   */
  OAUTH_KV: KVNamespace;

  /**
   * KV namespace holding the SINGLE SnapTrade user tuple ({userId, userSecret}).
   * Write-once-never-rotated; there is no upstream token rotation race to
   * worry about (unlike freeagent-mcp's FREEAGENT_KV).
   */
  SNAPTRADE_KV: KVNamespace;

  /** Set via wrangler secret put. Public-ish SnapTrade partner identifier. */
  SNAPTRADE_CLIENT_ID: string;

  /**
   * Set via wrangler secret put. Master HMAC SHA-256 signing secret. Leak =
   * full impersonation of every SnapTrade user under this clientId. P0
   * sensitivity — never log, never include in error bodies.
   */
  SNAPTRADE_CONSUMER_KEY: string;

  /**
   * Set via wrangler secret put. Pre-shared admin secret. Required as the
   * `admin` query parameter on /authorize before any auth code is issued.
   * Whoever knows ADMIN_SECRET can attach a new OAuth client.
   */
  ADMIN_SECRET: string;

  /** Public origin of this worker, e.g. "snaptrade-mcp.example.com". */
  WORKER_PUBLIC_HOST: string;

  /**
   * Workers Rate Limiting binding. Used to gate POST /oauth/register
   * against DCR flood. Configured in wrangler.toml `[[unsafe.bindings]]`.
   */
  DCR_RATELIMIT: { limit: (opts: { key: string }) => Promise<{ success: boolean }> };
}
