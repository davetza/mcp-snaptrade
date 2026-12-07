import type { OwnerMap, OwnerStore } from "../../../src/core/owners.js";

/**
 * KV-backed owner map. Stored under a SEPARATE key from `snaptrade:user`
 * (ADR-043) so editing a label never rewrites the write-once userSecret.
 *
 * Stored as a JSON object: { "<connectionId>": "<ownerName>", ... }
 */
const KEY = "snaptrade:owners";

export class KVOwnerStore implements OwnerStore {
  constructor(private readonly kv: KVNamespace) {}

  async loadMap(): Promise<OwnerMap> {
    const raw = await this.kv.get(KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return coerceOwnerMap(parsed);
    } catch {
      return {};
    }
  }

  async saveMap(map: OwnerMap): Promise<void> {
    await this.kv.put(KEY, JSON.stringify(map));
  }

  describe(): string {
    return "Cloudflare KV (key=snaptrade:owners)";
  }
}

/** Defensively reduce arbitrary JSON to a string->string record. */
function coerceOwnerMap(parsed: unknown): OwnerMap {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: OwnerMap = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}
