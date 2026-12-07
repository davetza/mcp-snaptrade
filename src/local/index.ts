#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import type { SnapTradeConfig } from "../core/config.js";
import type { SnapTradeContext } from "../core/context.js";
import { buildToolRegistry, describeTools, invokeToolAsMcpResult } from "../core/toolRegistry.js";
import { snaptradeSetup } from "../core/tools/setup.js";
import { snaptradeStatus } from "../core/tools/lifecycle.js";

import { KeychainUserStore } from "./keychainStore.js";
import { FileOwnerStore } from "./ownerStore.js";
import { stderrLogger } from "./log.js";
import { runSetupFlow } from "./setupCli.js";
import { runOwnersList, runSetOwner } from "./ownersCli.js";

// ============================================================
// Configuration
// ============================================================

/**
 * Read SnapTrade credentials from the environment.
 *
 * Source these from `~/.cloudflare/snaptrade-mcp.env`:
 *
 *   set -a; source ~/.cloudflare/snaptrade-mcp.env; set +a
 *
 * Both `SNAPTRADE_CLIENT_ID` and `SNAPTRADE_CONSUMER_KEY` must be set.
 */
function loadConfig(): SnapTradeConfig {
  const clientId = process.env.SNAPTRADE_CLIENT_ID;
  const consumerKey = process.env.SNAPTRADE_CONSUMER_KEY;
  if (!clientId || !consumerKey) {
    process.stderr.write(
      "ERROR: SNAPTRADE_CLIENT_ID and SNAPTRADE_CONSUMER_KEY environment variables must be set.\n" +
        "Drop your credentials into ~/.cloudflare/snaptrade-mcp.env and source it:\n" +
        "  set -a; source ~/.cloudflare/snaptrade-mcp.env; set +a\n",
    );
    process.exit(2);
  }
  return { clientId, consumerKey };
}

function buildLocalContext(): SnapTradeContext {
  return {
    userStore: new KeychainUserStore(),
    ownerStore: new FileOwnerStore(),
    config: loadConfig(),
    logger: stderrLogger,
  };
}

// ============================================================
// CLI subcommand: `node dist/local/index.js setup | status | reset | help`
// ============================================================

async function maybeRunCli(): Promise<boolean> {
  const sub = process.argv[2];
  if (!sub) return false;

  if (sub === "setup") {
    const ctx = buildLocalContext();
    const reconnectConnectionId = process.argv[3];
    try {
      await runSetupFlow(ctx, { reconnectConnectionId });
      process.exit(0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`\nSetup failed: ${msg}\n`);
      process.exit(1);
    }
  }

  if (sub === "status") {
    const ctx = buildLocalContext();
    const status = await snaptradeStatus(ctx);
    process.stdout.write(JSON.stringify(status, null, 2) + "\n");
    process.exit(0);
  }

  if (sub === "owners") {
    const ctx = buildLocalContext();
    try {
      await runOwnersList(ctx);
      process.exit(0);
    } catch (err) {
      process.stderr.write(`\nowners failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    }
  }

  if (sub === "set-owner") {
    const connectionId = process.argv[3];
    const name = process.argv[4];
    if (!connectionId || !name) {
      process.stderr.write(`Usage: snaptrade-mcp set-owner <connectionId> "<name>"\n`);
      process.exit(2);
    }
    const ctx = buildLocalContext();
    try {
      await runSetOwner(ctx, connectionId, name);
      process.exit(0);
    } catch (err) {
      process.stderr.write(`\nset-owner failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    }
  }

  if (sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(
      `snaptrade-mcp (local stdio)\n\n` +
        `Usage:\n` +
        `  snaptrade-mcp setup [reconnect_connection_id]\n` +
        `      Register a SnapTrade user (idempotent) and open the Connection Portal in your browser.\n` +
        `      Optional positional arg drops you into broker re-auth for a disabled connection.\n` +
        `  snaptrade-mcp status\n` +
        `      Print current registration + connection state as JSON.\n` +
        `  snaptrade-mcp owners\n` +
        `      List broker connections with their accounts and current owner labels.\n` +
        `  snaptrade-mcp set-owner <connectionId> "<name>"\n` +
        `      Assign an owner label to a connection (updates local map + pushes to Worker KV).\n` +
        `  snaptrade-mcp\n` +
        `      Start the MCP stdio server (used by Claude Code).\n\n` +
        `Required environment:\n` +
        `  SNAPTRADE_CLIENT_ID, SNAPTRADE_CONSUMER_KEY (source ~/.cloudflare/snaptrade-mcp.env)\n`,
    );
    process.exit(0);
  }

  process.stderr.write(`Unknown subcommand: ${sub}\n`);
  process.exit(2);
}

// ============================================================
// MCP server
// ============================================================

async function startMcpServer(): Promise<void> {
  const ctx = buildLocalContext();

  const tools = buildToolRegistry(ctx, async (input) => {
    // Local stdio: the setup handler runs the registration + browser-open
    // flow inline, blocks until the user has at least clicked through to the
    // broker, and returns the structured result the model can reference.
    const result = await snaptradeSetup(ctx, input, {});
    return result;
  });

  const server = new Server(
    { name: "snaptrade-mcp", version: "0.2.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: describeTools(tools),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    return invokeToolAsMcpResult(tools, name, rawArgs, ctx.logger);
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  ctx.logger.info("snaptrade-mcp (local stdio) connected");
}

// ============================================================
// Entry
// ============================================================

(async () => {
  const handled = await maybeRunCli();
  if (handled) return;
  await startMcpServer();
})().catch((err) => {
  process.stderr.write(`Fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
