import { z, ZodError } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import type { SnapTradeContext } from "./context.js";
import {
  SnapTradeAuthError,
  SnapTradeBadRequestError,
  SnapTradeConnectionDisabledError,
  SnapTradeNotRegisteredError,
  SnapTradeRateLimitError,
  SnapTradeUpstreamError,
} from "./client.js";
import { UnknownOwnerError } from "./owners.js";

import {
  ApiGet,
  GetAccountHoldings,
  GetDividends,
  ListActivities,
  NoArgs,
  OwnerFilter,
  Setup,
  type SetupInput,
} from "./schemas.js";

import { snaptradeStatus } from "./tools/lifecycle.js";
import { listConnections } from "./tools/connections.js";
import { getAccountHoldings, listAccounts } from "./tools/accounts.js";
import { listBalances } from "./tools/balances.js";
import { listPositions } from "./tools/positions.js";
import { getDividends, listActivities } from "./tools/activities.js";
import { apiGetEscape } from "./tools/generic.js";

export interface ToolDef {
  name: string;
  description: string;
  schema: z.ZodTypeAny;
  invoke: (rawArgs: unknown) => Promise<unknown>;
}

export interface ToolListing {
  name: string;
  description: string;
  inputSchema: object;
}

function tool<TSchema extends z.ZodTypeAny>(def: {
  name: string;
  description: string;
  schema: TSchema;
  handler: (input: z.infer<TSchema>) => Promise<unknown>;
}): ToolDef {
  return {
    name: def.name,
    description: def.description,
    schema: def.schema,
    invoke: async (rawArgs) => {
      const parsed = def.schema.parse(rawArgs ?? {});
      return def.handler(parsed);
    },
  };
}

/**
 * Build the full tool registry for a deployment.
 *
 * The `setupHandler` parameter is target-specific:
 *  - Local stdio: opens the Connection Portal URL in the operator's default
 *    browser after registering the user (or skipping if already registered).
 *  - Worker: returns the Portal URL string for the model to relay to the
 *    operator (the operator opens it manually). Worker's customRedirect lands
 *    on the /connected confirmation page.
 *
 * Either way, `snaptrade_setup` is IDEMPOTENT — implementations must check
 * the UserStore first and never re-register an existing user.
 */
export function buildToolRegistry(
  ctx: SnapTradeContext,
  setupHandler: (input: SetupInput) => Promise<unknown>,
): ToolDef[] {
  return [
    tool({
      name: "snaptrade_setup",
      description:
        "Idempotent SnapTrade user-registration + Connection Portal URL minting. On first call, registers a SnapTrade user and persists the userSecret locally. On every call, returns a fresh Connection Portal URL (5-minute expiry) the operator opens in a browser to link a broker. Pass `reconnect_connection_id` to drop into broker re-auth for a disabled connection.",
      schema: Setup,
      handler: async (input) => setupHandler(input),
    }),
    tool({
      name: "snaptrade_status",
      description:
        "Four-state health report: `not_registered` | `connected` | `connection_broken` | `registered_but_unreachable`. The fourth state (`registered_but_unreachable`) is set when the user IS registered locally but the SnapTrade API call itself failed for a non-auth reason (e.g. network glitch). Surfaces any disabled connections with their IDs (pass to snaptrade_setup as reconnect_connection_id to fix).",
      schema: NoArgs,
      handler: async () => snaptradeStatus(ctx),
    }),
    tool({
      name: "snaptrade_list_connections",
      description:
        "List broker connections under the current user. Each row carries an `owner` label (e.g. 'David'/'Alex', or 'unassigned' if not yet labelled) and a `disabled` flag — true means the broker needs re-auth via snaptrade_setup({reconnect_connection_id: <id>}). `any_unassigned: true` means a freshly-linked connection still needs `set-owner`. Optional `owner` filter.",
      schema: OwnerFilter,
      handler: async (input) => listConnections(ctx, input),
    }),
    tool({
      name: "snaptrade_list_accounts",
      description:
        "List all linked brokerage accounts (across every connection and account holder). Each account carries an `owner` label (e.g. 'David'/'Alex'). Use the `id` as `account_id` for the per-account tools. Optional `owner` filter (case-insensitive; unknown owner errors).",
      schema: OwnerFilter,
      handler: async (input) => listAccounts(ctx, input),
    }),
    tool({
      name: "snaptrade_get_account_holdings",
      description:
        "Get the full holdings snapshot for one account: balances, positions, option positions, orders, total_value, and the account's `owner` label. Single-call alternative to chaining list_balances + list_positions for a specific account.",
      schema: GetAccountHoldings,
      handler: async (input) => getAccountHoldings(ctx, input),
    }),
    tool({
      name: "snaptrade_list_balances",
      description:
        "Cash balances across every linked account. Per-account (with `owner` label), per-currency. Mixed-currency totals are NOT computed (would need FX rates SnapTrade does not provide). Optional `owner` filter restricts to one account holder.",
      schema: OwnerFilter,
      handler: async (input) => listBalances(ctx, input),
    }),
    tool({
      name: "snaptrade_list_positions",
      description:
        "Holdings across every linked account, each tagged with its `owner`. Per-row `cost_basis_available` is FALSE when SnapTrade does not return an average_purchase_price (never silently zeroed). Optional `owner` filter restricts to one account holder.",
      schema: OwnerFilter,
      handler: async (input) => listPositions(ctx, input),
    }),
    tool({
      name: "snaptrade_list_activities",
      description:
        "Transactions / activities, each tagged with the account's `owner`. Filter by `account_id`, `owner`, date range (`from`/`to`), or `tax_year: 'YYYY/YY'` shortcut, and optionally a `types` array (e.g. ['DIVIDEND','BUY']). Default window: last 90 days. Soft cap: 500 rows (response sets truncated=true if hit).",
      schema: ListActivities,
      handler: async (input) => listActivities(ctx, input),
    }),
    tool({
      name: "snaptrade_get_dividends",
      description:
        "UK-tax-year-native dividend listing. Defaults to the current UK tax year (6 April → today). Returns per-currency, per-account AND per-owner totals. Optional `owner` filter restricts to one account holder. Cross-currency aggregation requires `convert_to: 'GBP'` AND every dividend already in GBP (FX out of scope).",
      schema: GetDividends,
      handler: async (input) => getDividends(ctx, input),
    }),
    tool({
      name: "snaptrade_api_get",
      description:
        "Escape hatch: GET any SnapTrade /api/v1/* path. clientId + timestamp are injected automatically; for user-scoped paths (containing /snapTrade/ or /accounts/), userId + userSecret are appended too. Read-only — this MCP exposes no write operations.",
      schema: ApiGet,
      handler: async (input) => apiGetEscape(ctx, input),
    }),
  ];
}

/** MCP-compatible tool descriptions (for tools/list responses). */
export function describeTools(tools: ToolDef[]): ToolListing[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: zodToJsonSchema(t.schema, { target: "openApi3" }) as object,
  }));
}

/** Wrap a tool invocation and convert thrown errors into MCP isError payloads. */
export async function invokeToolAsMcpResult(
  tools: ToolDef[],
  name: string,
  rawArgs: unknown,
  logger: { error: (m: string) => void },
): Promise<{ content: { type: "text"; text: string }[]; isError?: true }> {
  const def = tools.find((t) => t.name === name);
  if (!def) {
    return errorPayload(`Unknown tool: ${name}`);
  }
  try {
    const result = await def.invoke(rawArgs);
    return successPayload(result);
  } catch (err) {
    logger.error(`Tool ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
    return classifyError(err);
  }
}

function errorPayload(
  message: string,
  hint?: string,
): { content: { type: "text"; text: string }[]; isError: true } {
  const body: Record<string, string> = { error: message };
  if (hint) body.hint = hint;
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
}

function successPayload(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function classifyError(err: unknown): { content: { type: "text"; text: string }[]; isError: true } {
  if (err instanceof SnapTradeNotRegisteredError) {
    return errorPayload(err.message, "Run snaptrade_setup to register and link a broker.");
  }
  if (err instanceof UnknownOwnerError) {
    return errorPayload(
      err.message,
      err.validOwners.length
        ? `Use one of: ${err.validOwners.join(", ")}. Or omit the owner filter for all holders.`
        : "No owners assigned yet — run the set-owner CLI to label each connection.",
    );
  }
  if (err instanceof SnapTradeConnectionDisabledError) {
    return errorPayload(
      err.message,
      err.connectionId
        ? `Run snaptrade_setup({ reconnect_connection_id: "${err.connectionId}" })`
        : "Run snaptrade_list_connections to find the disabled connection_id, then snaptrade_setup({ reconnect_connection_id: <id> }).",
    );
  }
  if (err instanceof SnapTradeAuthError) {
    return errorPayload(
      err.message,
      "Signature or userSecret mismatch. Verify SNAPTRADE_CLIENT_ID + SNAPTRADE_CONSUMER_KEY are correct; if persistent, run snaptrade_reset and re-register.",
    );
  }
  if (err instanceof SnapTradeRateLimitError) {
    return errorPayload(
      err.message,
      err.retryAfterSeconds
        ? `Wait ${err.retryAfterSeconds} seconds before retrying.`
        : "Wait at least 60 seconds before retrying.",
    );
  }
  if (err instanceof SnapTradeBadRequestError) {
    return errorPayload(err.message);
  }
  if (err instanceof SnapTradeUpstreamError) {
    return errorPayload(err.message);
  }
  if (err instanceof ZodError) {
    return errorPayload(
      "Invalid tool input: " +
        err.issues.map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`).join("; "),
    );
  }
  if (err instanceof Error) {
    return errorPayload(err.message);
  }
  return errorPayload(String(err));
}
