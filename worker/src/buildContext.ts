import type { SnapTradeConfig } from "../../src/core/config.js";
import type { SnapTradeContext } from "../../src/core/context.js";

import type { Env } from "./env.js";
import { KVUserStore } from "./upstream/userStore.js";
import { KVOwnerStore } from "./upstream/ownerStore.js";
import { consoleLogger } from "./log.js";

/**
 * Public URL SnapTrade redirects the user's browser to after Connection
 * Portal completion. Static page; no callback processing happens — SnapTrade
 * has already updated its side, and our Worker will pick up the connection
 * on the next /mcp tool call.
 */
export function connectedPageURL(env: Env): string {
  return `https://${env.WORKER_PUBLIC_HOST}/connected`;
}

function buildSnapTradeConfig(env: Env): SnapTradeConfig {
  return {
    clientId: env.SNAPTRADE_CLIENT_ID,
    consumerKey: env.SNAPTRADE_CONSUMER_KEY,
  };
}

export function buildContext(env: Env): SnapTradeContext {
  return {
    userStore: new KVUserStore(env.SNAPTRADE_KV),
    ownerStore: new KVOwnerStore(env.SNAPTRADE_KV),
    config: buildSnapTradeConfig(env),
    logger: consoleLogger,
  };
}
