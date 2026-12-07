/**
 * `snaptrade_status` — four-state health report.
 *
 *   - `not_registered`              — no `{userId, userSecret}` in the local store
 *   - `connected`                   — registered AND every broker connection is enabled
 *   - `connection_broken`           — registered, but ≥1 `connection.disabled === true`
 *   - `registered_but_unreachable`  — registered locally, but the SnapTrade API
 *                                     call to enumerate connections failed for a
 *                                     non-auth reason (transient network issue,
 *                                     5xx, etc.). Distinct from connection_broken
 *                                     so callers don't reactively trigger a
 *                                     broker re-link on what's actually a flaky
 *                                     upstream.
 *
 * Surfaces the disabled `connection_id` so the next call to `snaptrade_setup`
 * can pass it as `reconnect_connection_id`.
 */
import { apiGet, peekUserStatus, SnapTradeAuthError } from "../client.js";
import type { SnapTradeContext } from "../context.js";

interface ConnectionRow {
  id: string;
  disabled?: boolean;
  brokerage?: { name?: string; slug?: string };
}

export type StatusState =
  | "not_registered"
  | "connected"
  | "connection_broken"
  | "registered_but_unreachable";

export interface StatusResult {
  state: StatusState;
  user_id: string | null;
  store: string;
  connection_count: number;
  disabled_connections: { connection_id: string; brokerage: string | null }[];
  /** Present only when state === "registered_but_unreachable". */
  reachability_error?: string;
}

export async function snaptradeStatus(ctx: SnapTradeContext): Promise<StatusResult> {
  const reg = await peekUserStatus(ctx);
  if (!reg.registered || reg.userId === null) {
    return {
      state: "not_registered",
      user_id: null,
      store: reg.storeDescription,
      connection_count: 0,
      disabled_connections: [],
    };
  }

  const user = await ctx.userStore.loadUser();
  if (!user) {
    // Shouldn't happen given peekUserStatus said registered, but be defensive.
    return {
      state: "not_registered",
      user_id: null,
      store: reg.storeDescription,
      connection_count: 0,
      disabled_connections: [],
    };
  }

  try {
    const connections = await apiGet<ConnectionRow[]>(ctx, "/api/v1/authorizations", {
      userId: user.userId,
      userSecret: user.userSecret,
    });

    const disabled = (Array.isArray(connections) ? connections : [])
      .filter((c) => c.disabled === true)
      .map((c) => ({
        connection_id: c.id,
        brokerage: c.brokerage?.name ?? c.brokerage?.slug ?? null,
      }));

    return {
      state: disabled.length > 0 ? "connection_broken" : "connected",
      user_id: user.userId,
      store: reg.storeDescription,
      connection_count: Array.isArray(connections) ? connections.length : 0,
      disabled_connections: disabled,
    };
  } catch (err) {
    if (err instanceof SnapTradeAuthError) {
      // Signature mismatch or invalid userSecret — escalate.
      throw err;
    }
    return {
      state: "registered_but_unreachable",
      user_id: user.userId,
      store: reg.storeDescription,
      connection_count: 0,
      disabled_connections: [],
      reachability_error: err instanceof Error ? err.message : String(err),
    };
  }
}
