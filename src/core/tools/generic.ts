import { apiGet, SnapTradeNotRegisteredError } from "../client.js";
import type { SnapTradeContext } from "../context.js";
import type { ApiGetInput } from "../schemas.js";

/**
 * Read-only escape hatch: GET any /api/v1/* SnapTrade path. The Zod schema
 * already rejects `..` segments; client.ts then resolves the path against the
 * SnapTrade origin and rejects any URL that escapes /api/v1/.
 *
 * `clientId` and `timestamp` are injected automatically. `userId` and
 * `userSecret` are appended IF the path target a user-scoped endpoint —
 * heuristic: the path contains "/snapTrade/" or "/accounts/" (every SnapTrade
 * user-data path matches one of these). Unscoped reference endpoints
 * (e.g. /referenceData/brokerages) pass through without user query params.
 */
export async function apiGetEscape(ctx: SnapTradeContext, input: ApiGetInput): Promise<unknown> {
  // Split path from any pre-existing query string so we can layer in
  // userId/userSecret without colliding with caller-provided params.
  const [bareePath, existingQuery = ""] = input.path.split("?", 2);
  const path = bareePath.startsWith("/") ? bareePath : `/${bareePath}`;

  const extraQuery: Record<string, string> = {};
  if (existingQuery) {
    // forEach for Workers type-compat (see snaptradeSign.ts canonicalizeQuery comment).
    new URLSearchParams(existingQuery).forEach((value, key) => {
      extraQuery[key] = value;
    });
  }

  // Prefix allowlist of known user-scoped path roots (security audit Gate 2 P1).
  // The previous heuristic (`path.includes("/snapTrade/")`) would also match
  // an attacker-crafted path containing `/snapTrade/` later in the URL or in
  // the query string. A prefix allowlist forces the path to start with one of
  // these well-known root segments before we inject userId+userSecret.
  // Endpoint paths discovered live 2026-05-21 — SnapTrade does NOT use
  // `/api/v1/snapTrade/*` prefixes for the user-scoped read endpoints. Real
  // shape:
  //   - /api/v1/accounts        (list accounts)
  //   - /api/v1/accounts/{id}/* (per-account: balances, positions, holdings)
  //   - /api/v1/authorizations  (broker connections)
  //   - /api/v1/activities      (transactions)
  //   - /api/v1/brokerages      (broker catalog — doesn't strictly need user auth)
  //   - /api/v1/snapTrade/login | /registerUser | /deleteUser (the lifecycle endpoints)
  const USER_SCOPED_PREFIXES = [
    "/api/v1/accounts",
    "/api/v1/authorizations",
    "/api/v1/activities",
    "/api/v1/brokerages",
    "/api/v1/snapTrade/",
  ];
  const looksUserScoped = USER_SCOPED_PREFIXES.some((p) => path.startsWith(p));
  if (looksUserScoped) {
    const user = await ctx.userStore.loadUser();
    if (!user) throw new SnapTradeNotRegisteredError();
    extraQuery.userId = user.userId;
    extraQuery.userSecret = user.userSecret;
  }

  return await apiGet<unknown>(ctx, path, extraQuery);
}
