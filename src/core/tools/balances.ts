import { apiGet, SnapTradeNotRegisteredError } from "../client.js";
import type { SnapTradeContext } from "../context.js";
import { canonicalizeOwnerFilter, matchesOwner, resolveOwner } from "../owners.js";
import type { OwnerFilterInput } from "../schemas.js";

interface BalanceRow {
  currency?: { code?: string; name?: string };
  cash?: number | null;
  buying_power?: number | null;
}

interface AccountRow {
  id: string;
  brokerage_authorization?: string;
  name?: string;
  institution_name?: string;
  number?: string;
  meta?: Record<string, unknown>;
  status?: string;
}

/**
 * Aggregate balances across every linked account (optionally one owner).
 *
 * Strategy: 1 call to /accounts → fan out 1 call per account to
 * /accounts/{id}/balances. When an owner filter is supplied, accounts are
 * pre-filtered BEFORE the fan-out so we don't make broker calls for the other
 * owner (ADR-043 #5).
 *
 * Returns native-currency totals only; mixing currencies into a single number
 * requires the caller to pass `convert_to: "GBP"` to a higher-level tool that
 * applies FX (deferred to v0.2).
 */
export async function listBalances(
  ctx: SnapTradeContext,
  input: OwnerFilterInput = {},
): Promise<{
  per_account: {
    account_id: string;
    account_name: string | null;
    owner: string;
    balances: BalanceRow[];
  }[];
  account_count: number;
}> {
  const [user, ownerMap] = await Promise.all([
    ctx.userStore.loadUser(),
    ctx.ownerStore.loadMap(),
  ]);
  if (!user) throw new SnapTradeNotRegisteredError();

  const ownerFilter = input.owner ? canonicalizeOwnerFilter(input.owner, ownerMap) : null;

  const accounts = await apiGet<AccountRow[]>(ctx, "/api/v1/accounts", {
    userId: user.userId,
    userSecret: user.userSecret,
  });
  let arr = Array.isArray(accounts) ? accounts : [];

  // Pre-filter accounts by owner before the fan-out.
  if (ownerFilter) {
    arr = arr.filter((acc) =>
      matchesOwner(resolveOwner(acc.brokerage_authorization, ownerMap), ownerFilter),
    );
  }

  const balanceRows = await Promise.all(
    arr.map(async (acc) => {
      const balances = await apiGet<BalanceRow[]>(
        ctx,
        `/api/v1/accounts/${encodeURIComponent(acc.id)}/balances`,
        { userId: user.userId, userSecret: user.userSecret },
      );
      return {
        account_id: acc.id,
        account_name: acc.name ?? null,
        owner: resolveOwner(acc.brokerage_authorization, ownerMap),
        balances: Array.isArray(balances) ? balances : [],
      };
    }),
  );

  return { per_account: balanceRows, account_count: arr.length };
}
