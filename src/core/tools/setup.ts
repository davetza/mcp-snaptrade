/**
 * `snaptrade_setup` tool implementation.
 *
 * Idempotent registration + Connection Portal URL minting. Architect ADR-034
 * mandates this MUST NOT re-call SnapTrade's `registerUser` if a user already
 * exists in the UserStore — re-registering rotates `userSecret` and orphans
 * every previously-linked broker connection.
 *
 * Returns a structured response containing the Portal URL, its 5-minute
 * expiry, and explicit notes the model can surface to the operator.
 */
import { apiPost } from "../client.js";
import type { SnapTradeContext } from "../context.js";
import { createConnectionPortalUrl, registerUser } from "../snaptradeAuth.js";
import type { SetupInput } from "../schemas.js";
import type { SnapTradeUser } from "../userStore.js";

export interface SetupResult {
  user_id: string;
  already_registered: boolean;
  portal_url: string;
  portal_url_expires_in_seconds: number;
  reconnect_connection_id: string | null;
  instructions: string;
}

/**
 * Optional broker to pre-select on the Connection Portal. Leave undefined to
 * let the user pick in the portal. Slugs are SnapTrade's canonical ones and
 * use hyphens, not underscores; list them with `/api/v1/brokerages`.
 */
const DEFAULT_BROKER: string | undefined = undefined;
/** SnapTrade Connection Portal links are valid for 5 minutes per their docs. */
const PORTAL_URL_TTL_SECONDS = 300;

/**
 * Run the setup flow.
 *
 * `customRedirect` is the absolute URL SnapTrade redirects the user's browser
 * to after linking. The Worker deployment passes its public /connected page.
 * The local stdio deployment passes undefined, letting SnapTrade show its own
 * success confirmation.
 */
export async function snaptradeSetup(
  ctx: SnapTradeContext,
  input: SetupInput,
  options: { customRedirect?: string },
): Promise<SetupResult> {
  const existing = await ctx.userStore.loadUser();
  let user: SnapTradeUser;
  let alreadyRegistered: boolean;

  if (existing) {
    user = existing;
    alreadyRegistered = true;
    ctx.logger.info(
      `snaptrade_setup: user ${user.userId} already registered; minting fresh portal URL.`,
    );
  } else {
    user = await registerUser(ctx);
    await ctx.userStore.saveUser(user);
    alreadyRegistered = false;
    ctx.logger.info(`snaptrade_setup: registered new SnapTrade user ${user.userId}.`);
  }

  const portalUrl = await createConnectionPortalUrl(ctx, user, {
    broker: input.reconnect_connection_id ? undefined : DEFAULT_BROKER,
    reconnectConnectionId: input.reconnect_connection_id,
    customRedirect: options.customRedirect,
  });

  return {
    user_id: user.userId,
    already_registered: alreadyRegistered,
    portal_url: portalUrl,
    portal_url_expires_in_seconds: PORTAL_URL_TTL_SECONDS,
    reconnect_connection_id: input.reconnect_connection_id ?? null,
    instructions: input.reconnect_connection_id
      ? "Open `portal_url` in a browser to re-authorize the disabled broker connection. The URL expires in 5 minutes."
      : "Open `portal_url` in a browser to link a broker. The URL expires in 5 minutes. Once linked, call snaptrade_list_accounts to confirm.",
  };
}

/**
 * Admin-gated reset. Clears the locally-stored user, then calls SnapTrade's
 * `deleteUser` endpoint so the orphaned record on their side is removed too.
 * Exposed only via the operator-facing CLI / admin endpoint — NOT as an MCP
 * tool — because invoking it from a chat surface would destroy access.
 */
export async function snaptradeReset(ctx: SnapTradeContext): Promise<{ deleted_user_id: string | null }> {
  const existing = await ctx.userStore.loadUser();
  if (!existing) {
    return { deleted_user_id: null };
  }
  // Best-effort SnapTrade-side delete; we still clear local even if remote 4xxs
  // (e.g. user already gone).
  try {
    await apiPost(ctx, "/api/v1/snapTrade/deleteUser", undefined, {
      userId: existing.userId,
    });
  } catch (err) {
    ctx.logger.warn(
      "snaptrade_reset: remote deleteUser failed (clearing local anyway): " +
        (err instanceof Error ? err.message : String(err)),
    );
  }
  await ctx.userStore.clear();
  return { deleted_user_id: existing.userId };
}
