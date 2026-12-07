import type { SnapTradeConfig } from "./config.js";
import type { Logger } from "./log.js";
import type { OwnerStore } from "./owners.js";
import type { UserStore } from "./userStore.js";

/**
 * Bundle of dependencies passed to every core function. Each deployment
 * (local stdio, Cloudflare Worker) constructs one of these at startup or per
 * request.
 *
 * Equivalent role to FreeAgent's `FreeAgentContext`, but the auth model is
 * different: SnapTrade uses HMAC-signed REST calls with a per-user
 * `{userId, userSecret}` pair instead of refreshing OAuth tokens. The `UserStore`
 * holds that pair; the `SnapTradeConfig` holds the static `clientId` +
 * `consumerKey` (the master HMAC signing secret).
 */
export interface SnapTradeContext {
  userStore: UserStore;
  /**
   * connectionId -> owner-name map for multi-account-holder labelling.
   * Loaded lazily by tools (concurrently with the user record). Separate
   * from `userStore` by concern: non-secret display metadata vs the
   * write-once userSecret credential. (ADR-043.)
   */
  ownerStore: OwnerStore;
  config: SnapTradeConfig;
  logger: Logger;
}
