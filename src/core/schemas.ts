import { z } from "zod";

import { ISO_DATE_RE, TAX_YEAR_RE } from "./dates.js";

// ============================================================
// Primitives
// ============================================================

const ISODate = z
  .string()
  .regex(ISO_DATE_RE, "Date must be YYYY-MM-DD");

const TaxYear = z
  .string()
  .regex(TAX_YEAR_RE, "Tax year must be in the form YYYY/YY or YYYY-YY (e.g. '2025/26')");

/** UUID-shaped SnapTrade account or connection identifier. */
const AccountId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "Identifier must contain only A-Z, 0-9, '_', '-'.");

/** Owner display name filter (case-insensitive, trim-normalized at match time). */
const Owner = z
  .string()
  .min(1)
  .max(64)
  .describe(
    "Filter to one account holder by their owner label (e.g. 'David' or 'Alex'). Case-insensitive. Use 'unassigned' to find connections not yet labelled. An unknown owner value errors (it does not silently return empty).",
  );

// ============================================================
// Tool input schemas
// ============================================================

export const NoArgs = z.object({}).strict();

/** Shared optional owner filter for the list tools that fan out across accounts. */
export const OwnerFilter = z
  .object({
    owner: Owner.optional(),
  })
  .strict();

export const Setup = z
  .object({
    reconnect_connection_id: AccountId.optional().describe(
      "If a broker connection has gone disabled (visible via snaptrade_list_connections), pass its connection id here. SnapTrade will skip the broker picker and drop you straight into re-auth for that connection.",
    ),
  })
  .strict();

export const GetAccountHoldings = z
  .object({
    account_id: AccountId.describe(
      "SnapTrade account identifier (from snaptrade_list_accounts).",
    ),
  })
  .strict();

export const ListPositionsByAccount = GetAccountHoldings; // same shape

export const ListActivities = z
  .object({
    account_id: AccountId.optional().describe(
      "Restrict to a single account. Omit to query activities across all linked accounts.",
    ),
    from: ISODate.optional().describe(
      "Start date YYYY-MM-DD. Mutually exclusive with `tax_year`. Defaults to 90 days ago.",
    ),
    to: ISODate.optional().describe(
      "End date YYYY-MM-DD (exclusive — date < to). Mutually exclusive with `tax_year`. Defaults to today.",
    ),
    tax_year: TaxYear.optional().describe(
      "Shortcut: 'YYYY/YY' expands to the UK tax year (6 April → 6 April exclusive). Overrides `from`/`to`.",
    ),
    types: z
      .array(z.string().min(1))
      .max(20)
      .optional()
      .describe(
        "Filter to specific SnapTrade activity types (e.g. ['DIVIDEND'], ['BUY','SELL']). Omit for all types.",
      ),
    owner: Owner.optional(),
    max_results: z
      .number()
      .int()
      .min(1)
      .max(5000)
      .optional()
      .describe("Soft row cap; default 500. Response sets truncated=true if hit."),
  })
  .strict()
  .refine(
    (v) => !(v.tax_year && (v.from || v.to)),
    {
      message: "tax_year is mutually exclusive with from/to.",
      path: ["tax_year"],
    },
  );

export const GetDividends = z
  .object({
    tax_year: TaxYear.optional().describe(
      "UK tax year shortcut (e.g. '2025/26'). Defaults to the current UK tax year.",
    ),
    account_id: AccountId.optional().describe(
      "Restrict to a single account. Omit for all linked accounts.",
    ),
    owner: Owner.optional(),
    convert_to: z
      .enum(["GBP"])
      .optional()
      .describe(
        "If supplied, aggregate the total into this currency. Per-row values stay in native currency. Without this, no aggregation is performed — necessary because SnapTrade does not provide FX rates inline.",
      ),
    max_results: z.number().int().min(1).max(5000).optional(),
  })
  .strict();

export const ApiGet = z
  .object({
    path: z
      .string()
      .regex(
        /^\/[A-Za-z0-9_\-./?=&,%]+$/,
        "Path must start with '/' and contain only URL-safe characters.",
      )
      // Reject any `..` segment — defense-in-depth alongside the URL resolution
      // check in client.ts that confirms the path stays under /api/v1/.
      .refine((p) => !p.split(/[?#]/, 1)[0].split("/").includes(".."), {
        message: "Path must not contain '..' segments.",
      })
      // Reject scheme-relative URLs like `//evil.com/x` — the resolved URL would
      // jump to evil.com. The client.ts origin check catches it, but reject at
      // the model boundary too. (security audit Gate 2 P2.)
      .refine((p) => !p.startsWith("//"), {
        message: "Path must not start with '//'.",
      })
      // Reject percent-encoded `..` segments (`%2e%2e`, case-insensitive). WHATWG
      // URL parsing leaves these as literal characters in pathname, so the
      // `.includes("..")` check above misses them. (security audit Gate 2 P2.)
      .refine((p) => !/%2e%2e/i.test(p), {
        message: "Path must not contain percent-encoded '..' segments.",
      })
      .describe(
        "SnapTrade API path with leading slash. Example: '/api/v1/snapTrade/listUserAccounts' (clientId + timestamp + userId + userSecret are injected automatically; do NOT include them in path).",
      ),
  })
  .strict();

export type SetupInput = z.infer<typeof Setup>;
export type OwnerFilterInput = z.infer<typeof OwnerFilter>;
export type GetAccountHoldingsInput = z.infer<typeof GetAccountHoldings>;
export type ListActivitiesInput = z.infer<typeof ListActivities>;
export type GetDividendsInput = z.infer<typeof GetDividends>;
export type ApiGetInput = z.infer<typeof ApiGet>;
