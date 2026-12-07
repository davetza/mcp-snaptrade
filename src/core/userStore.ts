/**
 * Transport-agnostic SnapTrade user-identity persistence.
 *
 * SnapTrade scopes every user-data API call by `(userId, userSecret)`.
 *   - `userId` is partner-chosen (we use a constant — see `SNAPTRADE_USER_ID`
 *     in `src/core/snaptradeAuth.ts`).
 *   - `userSecret` is RETURNED by SnapTrade's `/snapTrade/registerUser` call.
 *     It must be persisted; re-calling `registerUser` rotates it and orphans
 *     every previously-linked broker connection.
 *
 * Implemented by:
 *   - `KeychainUserStore` (src/local/keychainStore.ts) — macOS Keychain
 *   - `KVUserStore`       (worker/src/upstream/userStore.ts) — Cloudflare KV
 *
 * Compared to FreeAgent's `TokenStore`, the lifecycle is simpler: write-once,
 * read-many, NEVER rotated. No expiry, no refresh — so no auth mutex and no
 * KV consistency race. The architect's note in ADR-034 makes this explicit.
 */

export interface SnapTradeUser {
  userId: string;
  userSecret: string;
}

export interface UserStore {
  saveUser(u: SnapTradeUser): Promise<void>;
  loadUser(): Promise<SnapTradeUser | null>;
  clear(): Promise<void>;
  /** Identifying name for diagnostics (Keychain service / KV namespace). */
  describe(): string;
}
