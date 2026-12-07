import { apiGet, SnapTradeNotRegisteredError } from "../client.js";
import type { SnapTradeContext } from "../context.js";
import { canonicalizeOwnerFilter, matchesOwner, resolveOwner } from "../owners.js";
import type { OwnerFilterInput } from "../schemas.js";

interface PositionRow {
  symbol?: {
    symbol?: {
      id?: string;
      symbol?: string;
      raw_symbol?: string;
      description?: string;
      currency?: { code?: string };
      exchange?: { code?: string; name?: string };
      type?: { code?: string; description?: string };
    };
  };
  units?: number;
  price?: number | null;
  average_purchase_price?: number | null;
  open_pnl?: number | null;
  fractional_units?: number | null;
}

interface AccountRow {
  id: string;
  brokerage_authorization?: string;
  name?: string;
}

/**
 * Aggregate positions across every linked account (optionally one owner).
 * Pre-filters accounts by owner before the fan-out (ADR-043 #5).
 *
 * Missing `average_purchase_price` is preserved as `null` and a per-row
 * `cost_basis_available` flag is set — never silently zeroed. (PM v0.1 AC #3.)
 */
export async function listPositions(
  ctx: SnapTradeContext,
  input: OwnerFilterInput = {},
): Promise<{
  per_account: {
    account_id: string;
    account_name: string | null;
    owner: string;
    positions: (PositionRow & { cost_basis_available: boolean })[];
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

  if (ownerFilter) {
    arr = arr.filter((acc) =>
      matchesOwner(resolveOwner(acc.brokerage_authorization, ownerMap), ownerFilter),
    );
  }

  const grouped = await Promise.all(
    arr.map(async (acc) => {
      const positions = await apiGet<PositionRow[]>(
        ctx,
        `/api/v1/accounts/${encodeURIComponent(acc.id)}/positions`,
        { userId: user.userId, userSecret: user.userSecret },
      );
      const rows = Array.isArray(positions) ? positions : [];
      return {
        account_id: acc.id,
        account_name: acc.name ?? null,
        owner: resolveOwner(acc.brokerage_authorization, ownerMap),
        positions: rows.map((p) => ({
          ...p,
          cost_basis_available:
            typeof p.average_purchase_price === "number" && Number.isFinite(p.average_purchase_price),
        })),
      };
    }),
  );

  return { per_account: grouped, account_count: arr.length };
}
