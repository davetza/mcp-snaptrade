/**
 * SnapTrade user lifecycle: registerUser + Connection Portal URL (login).
 *
 * Architect ADR-034 invariant:
 *   - `registerUser` is called EXACTLY ONCE per deployment. Calling it a
 *     second time rotates `userSecret` and orphans every linked broker
 *     connection. `snaptrade_setup` must enforce idempotence by checking the
 *     UserStore first; only `snaptrade_reset` may force a re-registration.
 */

import { apiPost } from "./client.js";
import type { SnapTradeContext } from "./context.js";
import type { SnapTradeUser } from "./userStore.js";

/** Endpoint path constants — central so URL changes only touch this file. */
const REGISTER_USER_PATH = "/api/v1/snapTrade/registerUser";
const LOGIN_PATH = "/api/v1/snapTrade/login";

interface RegisterUserResponse {
  userId: string;
  userSecret: string;
}

/**
 * Stable userId for this single-tenant deployment. SnapTrade's userId is
 * partner-chosen, so we pick one constant value and persist the userSecret
 * SnapTrade hands back. Used by every subsequent data call.
 *
 * Changing this constant after first registration is destructive — the new
 * userId has no broker connections. Don't change it without first calling
 * snaptrade_reset.
 */
export const SNAPTRADE_USER_ID = "snaptrade-mcp-david";

/**
 * Register the (one and only) SnapTrade end-user for this deployment.
 *
 * Returns the fresh `{userId, userSecret}` tuple. The caller is responsible
 * for persisting it to the UserStore BEFORE returning to the model, so that
 * a crash between request and response can't strand the secret in SnapTrade
 * with no local record.
 */
export async function registerUser(ctx: SnapTradeContext): Promise<SnapTradeUser> {
  const response = await apiPost<RegisterUserResponse>(ctx, REGISTER_USER_PATH, {
    userId: SNAPTRADE_USER_ID,
  });
  if (typeof response.userId !== "string" || typeof response.userSecret !== "string") {
    throw new Error("SnapTrade registerUser returned an unexpected payload shape.");
  }
  return { userId: response.userId, userSecret: response.userSecret };
}

interface LoginResponse {
  redirectURI: string;
  sessionId?: string;
}

export interface ConnectionPortalOptions {
  /**
   * Pre-select a specific broker on the Connection Portal. Slugs are
   * SnapTrade's canonical ones and use hyphens, not underscores. Use
   * `/api/v1/brokerages` via `snaptrade_api_get` to discover them.
   */
  broker?: string;
  /**
   * Reconnect an existing connection that's been marked disabled. When set,
   * SnapTrade drops the user straight into the broker re-auth flow for that
   * connection instead of showing the broker picker.
   */
  reconnectConnectionId?: string;
  /**
   * Where SnapTrade redirects the user's browser AFTER they finish linking.
   * For the Worker deployment this is our /connected page; for local stdio,
   * we pass undefined and SnapTrade falls back to its own confirmation page.
   */
  customRedirect?: string;
}

/**
 * Mint a Connection Portal URL the user opens in a browser to link a broker.
 *
 * The URL has a 5-minute lifetime — surface that to the model in tool
 * response text so a stale link isn't mistaken for a server-side failure.
 */
export async function createConnectionPortalUrl(
  ctx: SnapTradeContext,
  user: SnapTradeUser,
  opts: ConnectionPortalOptions = {},
): Promise<string> {
  // SnapTrade's POST /snapTrade/login expects `userId` and `userSecret` in the
  // QUERY string (alongside the auto-injected clientId+timestamp), with body
  // carrying only the broker-selection / redirect options. Putting userId/
  // userSecret in the body produces a 401 "Invalid userID or userSecret"
  // because the signature SnapTrade computes from query+body disagrees with
  // ours — observed live 2026-05-21.
  const extraQuery: Record<string, string> = {
    userId: user.userId,
    userSecret: user.userSecret,
  };

  const body: Record<string, unknown> = {
    immediateRedirect: true,
  };
  if (opts.broker !== undefined) body.broker = opts.broker;
  if (opts.reconnectConnectionId !== undefined) body.reconnect = opts.reconnectConnectionId;
  if (opts.customRedirect !== undefined) body.customRedirect = opts.customRedirect;

  const response = await apiPost<LoginResponse>(ctx, LOGIN_PATH, body, extraQuery);
  if (typeof response.redirectURI !== "string" || response.redirectURI.length === 0) {
    throw new Error("SnapTrade login response did not include a redirectURI.");
  }
  return response.redirectURI;
}
