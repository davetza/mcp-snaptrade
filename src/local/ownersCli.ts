import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { SnapTradeContext } from "../core/context.js";
import { resolveOwner, UNASSIGNED } from "../core/owners.js";
import { listConnections } from "../core/tools/connections.js";
import { listAccounts } from "../core/tools/accounts.js";

/**
 * SNAPTRADE_KV namespace id — matches worker/wrangler.toml. Not a secret (it's
 * an identifier; the namespace contents are protected by the API token). Can be
 * overridden via env if the deployment's namespace changes.
 */
const SNAPTRADE_KV_NAMESPACE_ID =
  process.env.SNAPTRADE_KV_NAMESPACE_ID ?? "REPLACE_WITH_YOUR_KV_NAMESPACE_ID";
const KV_KEY = "snaptrade:owners";

interface CfConfig {
  account_id: string;
  api_token: string;
}

function loadCfConfig(): CfConfig | null {
  try {
    const raw = readFileSync(join(homedir(), ".cloudflare", "config.json"), "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.account_id === "string" && typeof parsed.api_token === "string") {
      return { account_id: parsed.account_id, api_token: parsed.api_token };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * `owners` — print every connection with its current owner label and the
 * accounts that belong to it, so the operator can see which connection ID maps
 * to whom before running set-owner.
 */
export async function runOwnersList(ctx: SnapTradeContext): Promise<void> {
  const [connResult, acctResult, map] = await Promise.all([
    listConnections(ctx, {}),
    listAccounts(ctx, {}),
    ctx.ownerStore.loadMap(),
  ]);

  // Group account names by their connection id (brokerage_authorization).
  const accountsByConn = new Map<string, string[]>();
  for (const acc of acctResult.accounts) {
    const connId = acc.brokerage_authorization ?? "(none)";
    const label = `${acc.name ?? "?"}${acc.number ? ` [${acc.number}]` : ""}`;
    accountsByConn.set(connId, [...(accountsByConn.get(connId) ?? []), label]);
  }

  process.stdout.write(`\nSnapTrade connections + owner labels (store: ${ctx.ownerStore.describe()})\n`);
  process.stdout.write("=".repeat(72) + "\n");
  for (const conn of connResult.connections) {
    const owner = resolveOwner(conn.id, map);
    const flag = owner === UNASSIGNED ? "  <-- UNASSIGNED, run set-owner" : "";
    process.stdout.write(`\nConnection: ${conn.id}\n`);
    process.stdout.write(`  Owner:    ${owner}${flag}\n`);
    process.stdout.write(`  Broker:   ${conn.brokerage?.name ?? "?"}${conn.disabled ? " (DISABLED)" : ""}\n`);
    const accts = accountsByConn.get(conn.id) ?? [];
    process.stdout.write(`  Accounts: ${accts.length ? accts.join(", ") : "(none)"}\n`);
  }
  process.stdout.write("\n");
  process.stdout.write(`To assign: node dist/local/index.js set-owner <connectionId> "<name>"\n\n`);
}

/**
 * `set-owner <connId> "<name>"` — update the local owner map AND push the full
 * map to the Worker's KV so the remote deployment (Cowork / Claude Code HTTP)
 * sees the label without a redeploy. Writes ONLY the `snaptrade:owners` key —
 * never touches `snaptrade:user`. (ADR-043.)
 */
export async function runSetOwner(
  ctx: SnapTradeContext,
  connectionId: string,
  name: string,
): Promise<void> {
  const map = await ctx.ownerStore.loadMap();
  map[connectionId] = name;
  await ctx.ownerStore.saveMap(map);
  process.stdout.write(`Local: set ${connectionId} -> "${name}" (${ctx.ownerStore.describe()})\n`);

  const cf = loadCfConfig();
  const body = JSON.stringify(map);
  if (!cf) {
    process.stderr.write(
      "\nCould not read ~/.cloudflare/config.json — local map updated, but NOT pushed to the Worker.\n" +
        "Push manually:\n" +
        `  echo '${body}' | npx wrangler kv key put '${KV_KEY}' --namespace-id=${SNAPTRADE_KV_NAMESPACE_ID}\n`,
    );
    return;
  }

  const url =
    `https://api.cloudflare.com/client/v4/accounts/${cf.account_id}` +
    `/storage/kv/namespaces/${SNAPTRADE_KV_NAMESPACE_ID}/values/${encodeURIComponent(KV_KEY)}`;
  try {
    const res = await fetch(url, {
      method: "PUT",
      headers: { Authorization: `Bearer ${cf.api_token}`, "Content-Type": "text/plain" },
      body,
    });
    if (res.ok) {
      process.stdout.write(`Worker KV: pushed snaptrade:owners (${Object.keys(map).length} entries).\n`);
    } else {
      const text = await res.text();
      process.stderr.write(
        `\nWorker KV push failed (${res.status}): ${text.slice(0, 200)}\n` +
          "Local map is updated; push manually with the wrangler command if needed.\n",
      );
    }
  } catch (err) {
    process.stderr.write(
      `\nWorker KV push error: ${err instanceof Error ? err.message : String(err)}\n` +
        "Local map is updated; push manually if needed.\n",
    );
  }
}
