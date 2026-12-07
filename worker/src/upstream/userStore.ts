import type { SnapTradeUser, UserStore } from "../../../src/core/userStore.js";

/**
 * Persistence shape inside KV. Stored as JSON under a single key.
 *
 * Architect ADR-034: write-once, never rotated. The eventual-consistency
 * window matters only on the very first `snaptrade_setup` call after a
 * fresh KV — afterwards reads are stable. If two concurrent isolates both
 * register (which would require two operators triggering setup simultaneously
 * in the same minute), one of them loses the KV write and orphans a userSecret
 * on SnapTrade's side. The single-tenant model makes that vanishingly unlikely.
 */
interface KvPayload {
  user_id: string;
  user_secret: string;
}

const KEY = "snaptrade:user";

export class KVUserStore implements UserStore {
  constructor(private readonly kv: KVNamespace) {}

  async saveUser(u: SnapTradeUser): Promise<void> {
    const payload: KvPayload = {
      user_id: u.userId,
      user_secret: u.userSecret,
    };
    await this.kv.put(KEY, JSON.stringify(payload));
  }

  async loadUser(): Promise<SnapTradeUser | null> {
    const raw = await this.kv.get(KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<KvPayload>;
      if (typeof parsed.user_id !== "string" || typeof parsed.user_secret !== "string") {
        return null;
      }
      return { userId: parsed.user_id, userSecret: parsed.user_secret };
    } catch {
      return null;
    }
  }

  async clear(): Promise<void> {
    await this.kv.delete(KEY);
  }

  describe(): string {
    return "Cloudflare KV (key=snaptrade:user)";
  }
}
