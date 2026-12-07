/**
 * Owner labelling for multi-account-holder deployments.
 *
 * This MCP keeps ONE SnapTrade user (ADR-034) but that user can hold multiple
 * broker connections — e.g. one person's broker login AND a second person's
 * login, each a separate connection (`brokerage_authorization`) because the
 * credentials differ. SnapTrade exposes no account-holder name, so we map each
 * connection ID to a human owner label ourselves.
 *
 * The map is non-secret display metadata, deliberately stored SEPARATELY from
 * the `snaptrade:user` record (which holds the write-once `userSecret` — a
 * full-impersonation credential per ADR-034). Rewriting a label must never
 * touch that key. (ADR-043.)
 */

/** connectionId (a SnapTrade `brokerage_authorization`) -> owner display name. */
export type OwnerMap = Record<string, string>;

/** Label used when a connection has no owner assigned yet. */
export const UNASSIGNED = "unassigned";

export interface OwnerStore {
  /** Load the connectionId -> owner map. Returns {} if none set. Never throws. */
  loadMap(): Promise<OwnerMap>;
  /** Overwrite the entire map. */
  saveMap(map: OwnerMap): Promise<void>;
  /** Identifying name for diagnostics. */
  describe(): string;
}

/**
 * Thrown when an `owner` filter value matches no assigned owner. We error
 * rather than return an empty set: in a finance tool, silently returning
 * "no results" for a typo'd owner ("chiarra") could be read as "this person
 * has nothing", which is dangerous. (PM v0.2 decision.)
 */
export class UnknownOwnerError extends Error {
  readonly name = "UnknownOwnerError" as const;
  constructor(
    public readonly requested: string,
    public readonly validOwners: string[],
  ) {
    super(
      `Unknown owner '${requested}'. Valid owners: ${
        validOwners.length ? validOwners.join(", ") : "(none assigned yet — run the set-owner CLI)"
      }.`,
    );
  }
}

/** Resolve the owner for a connection ID. Returns UNASSIGNED if unmapped. */
export function resolveOwner(connectionId: string | undefined, map: OwnerMap): string {
  if (!connectionId) return UNASSIGNED;
  return map[connectionId] ?? UNASSIGNED;
}

/** Distinct owner names present in the map, sorted (canonical-cased). */
export function knownOwners(map: OwnerMap): string[] {
  return Array.from(new Set(Object.values(map))).sort((a, b) => a.localeCompare(b));
}

/** Normalize an owner string for comparison: trim + lowercase. */
function normalizeOwner(s: string): string {
  return s.trim().toLowerCase();
}

/**
 * Resolve a requested filter value to the canonical owner label it matches
 * (case-insensitive, trim-normalized), or throw UnknownOwnerError.
 *
 * `"unassigned"` is always a valid filter target so the operator can find
 * connections that still need labelling.
 */
export function canonicalizeOwnerFilter(requested: string, map: OwnerMap): string {
  const norm = normalizeOwner(requested);
  const candidates = [...knownOwners(map), UNASSIGNED];
  const match = candidates.find((o) => normalizeOwner(o) === norm);
  if (!match) {
    throw new UnknownOwnerError(requested, knownOwners(map));
  }
  return match;
}

/** Does a row's resolved owner match an already-canonicalized filter value? */
export function matchesOwner(rowOwner: string, canonicalFilter: string): boolean {
  return normalizeOwner(rowOwner) === normalizeOwner(canonicalFilter);
}
