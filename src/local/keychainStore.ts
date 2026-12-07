import { Entry } from "@napi-rs/keyring";
import type { SnapTradeUser, UserStore } from "../core/userStore.js";

/**
 * macOS Keychain implementation of UserStore.
 *
 * Service name `com.example.snaptrade-mcp` is the Keychain "Service" field
 * (analogous to a namespace). The two accounts store `userId` and `userSecret`
 * separately so a partial-write crash leaves a deterministic missing-field
 * state (both null) rather than a torn pair.
 */
const SERVICE = "com.example.snaptrade-mcp";

const ACCOUNTS = {
  userId: "user_id",
  userSecret: "user_secret",
} as const;

function entry(account: string): Entry {
  return new Entry(SERVICE, account);
}

function safeGet(account: string): string | null {
  try {
    const value = entry(account).getPassword();
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export class KeychainUserStore implements UserStore {
  async saveUser(u: SnapTradeUser): Promise<void> {
    entry(ACCOUNTS.userId).setPassword(u.userId);
    entry(ACCOUNTS.userSecret).setPassword(u.userSecret);
  }

  async loadUser(): Promise<SnapTradeUser | null> {
    const userId = safeGet(ACCOUNTS.userId);
    const userSecret = safeGet(ACCOUNTS.userSecret);
    if (!userId || !userSecret) {
      return null;
    }
    return { userId, userSecret };
  }

  async clear(): Promise<void> {
    for (const account of Object.values(ACCOUNTS)) {
      try {
        entry(account).deletePassword();
      } catch {
        /* best-effort */
      }
    }
  }

  describe(): string {
    return `macOS Keychain (service=${SERVICE})`;
  }
}
