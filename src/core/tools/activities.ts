import { apiGet, SnapTradeNotRegisteredError } from "../client.js";
import type { SnapTradeContext } from "../context.js";
import { daysAgo, parseTaxYear, todayISO, ukTaxYearStart } from "../dates.js";
import {
  canonicalizeOwnerFilter,
  matchesOwner,
  resolveOwner,
  type OwnerMap,
} from "../owners.js";
import { applyCap } from "../paginate.js";
import type { GetDividendsInput, ListActivitiesInput } from "../schemas.js";

interface ResolvedAccount {
  id: string;
  name: string | null;
  owner: string;
}

interface ActivityRow {
  id?: string;
  symbol?: {
    symbol?: {
      symbol?: string;
      description?: string;
      currency?: { code?: string };
    };
  } | null;
  option_symbol?: unknown;
  currency?: { code?: string };
  type?: string;
  description?: string;
  amount?: number | null;
  price?: number | null;
  units?: number | null;
  fee?: number | null;
  fx_rate?: number | null;
  external_reference_id?: string | null;
  trade_date?: string;
  settlement_date?: string;
  institution?: string;
  /** Account identity + owner. Stamped client-side by `fetchActivitiesFanOut`
   *  since the per-account endpoint doesn't include it on the row itself. */
  account?: ResolvedAccount;
}

interface ActivitiesResponse {
  data?: ActivityRow[];
  pagination?: unknown;
}

interface AccountRow {
  id: string;
  brokerage_authorization?: string;
  name?: string;
}

/**
 * Per-account activities endpoint discovered live 2026-05-21.
 *
 *   GET /api/v1/accounts/{accountId}/activities?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 *   Returns: { data: ActivityRow[], pagination: {...} }
 *
 * The bare `/api/v1/activities` endpoint that SnapTrade once exposed now
 * returns 410 Gone. Fan out per-account instead.
 */
async function fetchActivitiesFanOut(
  ctx: SnapTradeContext,
  user: { userId: string; userSecret: string },
  startDate: string,
  endDate: string,
  accounts: ResolvedAccount[],
): Promise<ActivityRow[]> {
  const perAccount = await Promise.all(
    accounts.map(async (acc) => {
      const response = await apiGet<ActivitiesResponse>(
        ctx,
        `/api/v1/accounts/${encodeURIComponent(acc.id)}/activities`,
        { userId: user.userId, userSecret: user.userSecret, startDate, endDate },
      );
      const rows = Array.isArray(response.data) ? response.data : [];
      return rows.map((r) => ({ ...r, account: acc }));
    }),
  );
  return perAccount.flat();
}

/**
 * Resolve which accounts to query, with owner labels. Always fetches the
 * accounts list (1 cheap call) so owner can be derived from each account's
 * brokerage_authorization. `accountId` narrows to one; `ownerFilter` narrows
 * to one person BEFORE the per-account activity fan-out (ADR-043 #5).
 */
async function resolveAccounts(
  ctx: SnapTradeContext,
  user: { userId: string; userSecret: string },
  accountId: string | undefined,
  ownerMap: OwnerMap,
  ownerFilter: string | null,
): Promise<ResolvedAccount[]> {
  const accounts = await apiGet<AccountRow[]>(ctx, "/api/v1/accounts", {
    userId: user.userId,
    userSecret: user.userSecret,
  });
  let arr = Array.isArray(accounts) ? accounts : [];
  if (accountId) arr = arr.filter((a) => a.id === accountId);

  let resolved = arr.map((a) => ({
    id: a.id,
    name: a.name ?? null,
    owner: resolveOwner(a.brokerage_authorization, ownerMap),
  }));
  if (ownerFilter) resolved = resolved.filter((a) => matchesOwner(a.owner, ownerFilter));
  return resolved;
}

function resolveDateRange(input: ListActivitiesInput): { from: string; to: string; source: string } {
  if (input.tax_year) {
    const { from, to } = parseTaxYear(input.tax_year);
    return { from, to, source: `tax_year ${input.tax_year}` };
  }
  const from = input.from ?? daysAgo(90);
  const to = input.to ?? todayISO();
  return { from, to, source: input.from || input.to ? "explicit from/to" : "default last 90 days" };
}

function inHalfOpenRange(row: ActivityRow, from: string, to: string): boolean {
  const stamp = row.trade_date ?? row.settlement_date;
  if (!stamp || typeof stamp !== "string") return false;
  const day = stamp.slice(0, 10);
  return day >= from && day < to;
}

export async function listActivities(
  ctx: SnapTradeContext,
  input: ListActivitiesInput,
): Promise<{
  items: ActivityRow[];
  truncated: boolean;
  query: {
    account_id: string | null;
    owner: string | null;
    from: string;
    to: string;
    range_source: string;
    types: string[] | null;
  };
}> {
  const [user, ownerMap] = await Promise.all([
    ctx.userStore.loadUser(),
    ctx.ownerStore.loadMap(),
  ]);
  if (!user) throw new SnapTradeNotRegisteredError();

  const ownerFilter = input.owner ? canonicalizeOwnerFilter(input.owner, ownerMap) : null;
  const { from, to, source } = resolveDateRange(input);
  const accounts = await resolveAccounts(ctx, user, input.account_id, ownerMap, ownerFilter);
  const rows = await fetchActivitiesFanOut(ctx, user, from, to, accounts);

  let filtered = rows.filter((r) => inHalfOpenRange(r, from, to));

  if (input.types && input.types.length > 0) {
    const wanted = new Set(input.types);
    filtered = filtered.filter((r) => typeof r.type === "string" && wanted.has(r.type));
  }

  filtered.sort((a, b) => {
    const aDay = a.trade_date ?? a.settlement_date ?? "";
    const bDay = b.trade_date ?? b.settlement_date ?? "";
    return bDay.localeCompare(aDay);
  });

  const capped = applyCap(filtered, { maxResults: input.max_results });
  return {
    items: capped.items,
    truncated: capped.truncated,
    query: {
      account_id: input.account_id ?? null,
      owner: ownerFilter,
      from,
      to,
      range_source: source,
      types: input.types && input.types.length > 0 ? input.types : null,
    },
  };
}

const DIVIDEND_TYPES = ["DIVIDEND"];

export async function getDividends(
  ctx: SnapTradeContext,
  input: GetDividendsInput,
): Promise<{
  items: ActivityRow[];
  truncated: boolean;
  query: { tax_year: string; from: string; to: string; account_id: string | null; owner: string | null };
  per_currency_totals: { currency: string; total: number; row_count: number }[];
  per_account_totals: {
    account_id: string;
    account_name: string | null;
    owner: string;
    currency: string;
    total: number;
    row_count: number;
  }[];
  per_owner_totals: { owner: string; currency: string; total: number; row_count: number }[];
  mixed_currencies: boolean;
  convert_to_gbp_total: number | null;
  fx_note: string | null;
}> {
  const [user, ownerMap] = await Promise.all([
    ctx.userStore.loadUser(),
    ctx.ownerStore.loadMap(),
  ]);
  if (!user) throw new SnapTradeNotRegisteredError();

  const ownerFilter = input.owner ? canonicalizeOwnerFilter(input.owner, ownerMap) : null;

  let taxYear = input.tax_year;
  let from: string, to: string;
  if (taxYear) {
    ({ from, to } = parseTaxYear(taxYear));
  } else {
    from = ukTaxYearStart();
    const startYearInt = Number.parseInt(from.slice(0, 4), 10);
    const computedEnd = `${startYearInt + 1}-04-06`;
    const today = todayISO();
    to = today < computedEnd ? today : computedEnd;
    taxYear = `${startYearInt}/${String((startYearInt + 1) % 100).padStart(2, "0")}`;
  }

  const accounts = await resolveAccounts(ctx, user, input.account_id, ownerMap, ownerFilter);
  const rows = await fetchActivitiesFanOut(ctx, user, from, to, accounts);

  const filtered = rows.filter(
    (r) => inHalfOpenRange(r, from, to) && DIVIDEND_TYPES.includes(r.type ?? ""),
  );
  filtered.sort((a, b) => (b.trade_date ?? "").localeCompare(a.trade_date ?? ""));
  const capped = applyCap(filtered, { maxResults: input.max_results });

  const byCurrency = new Map<string, { total: number; row_count: number }>();
  const byAccountCurrency = new Map<string, {
    account_id: string;
    account_name: string | null;
    owner: string;
    currency: string;
    total: number;
    row_count: number;
  }>();
  const byOwnerCurrency = new Map<string, { owner: string; currency: string; total: number; row_count: number }>();

  for (const r of capped.items) {
    const code = r.currency?.code ?? r.symbol?.symbol?.currency?.code ?? "UNKNOWN";
    const amount = typeof r.amount === "number" && Number.isFinite(r.amount) ? r.amount : 0;
    const acc = r.account ?? { id: "<unknown>", name: null, owner: "unassigned" };

    const cur = byCurrency.get(code) ?? { total: 0, row_count: 0 };
    cur.total += amount;
    cur.row_count += 1;
    byCurrency.set(code, cur);

    const accKey = `${acc.id}|${code}`;
    const accEntry = byAccountCurrency.get(accKey) ?? {
      account_id: acc.id,
      account_name: acc.name ?? null,
      owner: acc.owner,
      currency: code,
      total: 0,
      row_count: 0,
    };
    accEntry.total += amount;
    accEntry.row_count += 1;
    byAccountCurrency.set(accKey, accEntry);

    const ownerKey = `${acc.owner}|${code}`;
    const ownerEntry = byOwnerCurrency.get(ownerKey) ?? {
      owner: acc.owner,
      currency: code,
      total: 0,
      row_count: 0,
    };
    ownerEntry.total += amount;
    ownerEntry.row_count += 1;
    byOwnerCurrency.set(ownerKey, ownerEntry);
  }

  const perCurrencyTotals = Array.from(byCurrency.entries())
    .map(([currency, t]) => ({ currency, total: t.total, row_count: t.row_count }))
    .sort((a, b) => a.currency.localeCompare(b.currency));

  const perAccountTotals = Array.from(byAccountCurrency.values()).sort((a, b) => {
    const c = (a.account_name ?? a.account_id).localeCompare(b.account_name ?? b.account_id);
    return c !== 0 ? c : a.currency.localeCompare(b.currency);
  });

  const perOwnerTotals = Array.from(byOwnerCurrency.values()).sort((a, b) => {
    const c = a.owner.localeCompare(b.owner);
    return c !== 0 ? c : a.currency.localeCompare(b.currency);
  });

  const currencies = perCurrencyTotals.map((c) => c.currency).filter((c) => c !== "UNKNOWN");
  const mixed = currencies.length > 1;

  let convertToGbpTotal: number | null = null;
  let fxNote: string | null = null;
  if (input.convert_to === "GBP" && currencies.length > 0) {
    if (currencies.length === 1 && currencies[0] === "GBP") {
      convertToGbpTotal = perCurrencyTotals[0].total;
    } else {
      fxNote =
        "convert_to=GBP requested, but dividends include non-GBP currencies. SnapTrade does not provide inline FX, so cross-currency aggregation is not performed in v0.1. Per-currency totals are returned individually.";
    }
  } else if (input.convert_to === "GBP" && capped.items.length === 0) {
    convertToGbpTotal = 0;
  }

  return {
    items: capped.items,
    truncated: capped.truncated,
    query: { tax_year: taxYear, from, to, account_id: input.account_id ?? null, owner: ownerFilter },
    per_currency_totals: perCurrencyTotals,
    per_account_totals: perAccountTotals,
    per_owner_totals: perOwnerTotals,
    mixed_currencies: mixed,
    convert_to_gbp_total: convertToGbpTotal,
    fx_note: fxNote,
  };
}
