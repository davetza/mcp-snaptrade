import { apiGet, SnapTradeNotRegisteredError } from "../client.js";
import type { SnapTradeContext } from "../context.js";
import { canonicalizeOwnerFilter, matchesOwner, resolveOwner } from "../owners.js";
import type { GetAccountHoldingsInput, OwnerFilterInput } from "../schemas.js";

interface AccountRow {
  id: string;
  brokerage_authorization?: string;
  portfolio_group?: string;
  name?: string;
  number?: string;
  institution_name?: string;
  created_date?: string;
  meta?: Record<string, unknown>;
  cash_restrictions?: unknown[];
  sync_status?: {
    transactions?: { initial_sync_completed?: boolean; last_successful_sync?: string };
    holdings?: { initial_sync_completed?: boolean; last_successful_sync?: string };
  };
  balance?: { total?: { amount?: number; currency?: string } };
  status?: string;
}

type OwnedAccountRow = AccountRow & { owner: string };

interface HoldingsResponse {
  account?: AccountRow;
  balances?: unknown[];
  positions?: unknown[];
  option_positions?: unknown[];
  orders?: unknown[];
  total_value?: { amount?: number; currency?: string };
}

export async function listAccounts(
  ctx: SnapTradeContext,
  input: OwnerFilterInput = {},
): Promise<{ accounts: OwnedAccountRow[] }> {
  const [user, ownerMap] = await Promise.all([
    ctx.userStore.loadUser(),
    ctx.ownerStore.loadMap(),
  ]);
  if (!user) throw new SnapTradeNotRegisteredError();

  // Canonicalize the filter up-front so a typo errors before any work.
  const ownerFilter = input.owner ? canonicalizeOwnerFilter(input.owner, ownerMap) : null;

  const rows = await apiGet<AccountRow[]>(ctx, "/api/v1/accounts", {
    userId: user.userId,
    userSecret: user.userSecret,
  });
  const arr = Array.isArray(rows) ? rows : [];

  const stamped: OwnedAccountRow[] = arr.map((acc) => ({
    ...acc,
    owner: resolveOwner(acc.brokerage_authorization, ownerMap),
  }));

  const filtered = ownerFilter
    ? stamped.filter((acc) => matchesOwner(acc.owner, ownerFilter))
    : stamped;

  return { accounts: filtered };
}

/**
 * Holdings = balances + positions + option_positions + orders + total_value for
 * a single account. SnapTrade exposes `/accounts/{id}/holdings` as the single
 * round-trip; we surface it as one MCP tool to save the model from chaining.
 *
 * Owner is derived from the response's own account.brokerage_authorization — no
 * extra accounts call needed. (ADR-043 #4.)
 */
export async function getAccountHoldings(
  ctx: SnapTradeContext,
  input: GetAccountHoldingsInput,
): Promise<HoldingsResponse & { owner: string }> {
  const [user, ownerMap] = await Promise.all([
    ctx.userStore.loadUser(),
    ctx.ownerStore.loadMap(),
  ]);
  if (!user) throw new SnapTradeNotRegisteredError();

  const response = await apiGet<HoldingsResponse>(
    ctx,
    `/api/v1/accounts/${encodeURIComponent(input.account_id)}/holdings`,
    { userId: user.userId, userSecret: user.userSecret },
  );

  return { ...response, owner: resolveOwner(response.account?.brokerage_authorization, ownerMap) };
}
