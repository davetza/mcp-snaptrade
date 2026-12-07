import { apiGet, SnapTradeNotRegisteredError } from "../client.js";
import type { SnapTradeContext } from "../context.js";
import { canonicalizeOwnerFilter, matchesOwner, resolveOwner, UNASSIGNED } from "../owners.js";
import type { OwnerFilterInput } from "../schemas.js";

interface ConnectionRow {
  id: string;
  brokerage?: { name?: string; slug?: string };
  disabled?: boolean;
  type?: string;
  created_date?: string;
  updated_date?: string;
  meta?: Record<string, unknown>;
}

type OwnedConnectionRow = ConnectionRow & { owner: string };

export async function listConnections(
  ctx: SnapTradeContext,
  input: OwnerFilterInput = {},
): Promise<{
  connections: OwnedConnectionRow[];
  any_disabled: boolean;
  any_unassigned: boolean;
}> {
  const [user, ownerMap] = await Promise.all([
    ctx.userStore.loadUser(),
    ctx.ownerStore.loadMap(),
  ]);
  if (!user) throw new SnapTradeNotRegisteredError();

  const ownerFilter = input.owner ? canonicalizeOwnerFilter(input.owner, ownerMap) : null;

  const rows = await apiGet<ConnectionRow[]>(ctx, "/api/v1/authorizations", {
    userId: user.userId,
    userSecret: user.userSecret,
  });
  const arr = Array.isArray(rows) ? rows : [];

  const stamped: OwnedConnectionRow[] = arr.map((c) => ({
    ...c,
    owner: resolveOwner(c.id, ownerMap),
  }));

  const filtered = ownerFilter
    ? stamped.filter((c) => matchesOwner(c.owner, ownerFilter))
    : stamped;

  return {
    connections: filtered,
    any_disabled: filtered.some((c) => c.disabled === true),
    // Surfaced so a freshly-linked-but-unlabelled connection is obvious.
    any_unassigned: stamped.some((c) => c.owner === UNASSIGNED),
  };
}
