import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { OwnerMap, OwnerStore } from "../core/owners.js";

/**
 * Local-file-backed owner map for the stdio deployment.
 *
 * Stored as plain JSON at ~/.cloudflare/snaptrade-mcp-owners.json (parallel to
 * the env file). Deliberately NOT in the macOS Keychain: the owner map is
 * non-secret display metadata, unlike the userSecret in KeychainUserStore.
 * (ADR-043.)
 */
const DEFAULT_PATH = join(homedir(), ".cloudflare", "snaptrade-mcp-owners.json");

export class FileOwnerStore implements OwnerStore {
  constructor(private readonly path: string = DEFAULT_PATH) {}

  async loadMap(): Promise<OwnerMap> {
    try {
      if (!existsSync(this.path)) return {};
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: OwnerMap = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }

  async saveMap(map: OwnerMap): Promise<void> {
    mkdirSync(dirname(this.path), { recursive: true });
    // 0600 — owner-only. Not secret, but no reason to be world-readable.
    writeFileSync(this.path, JSON.stringify(map, null, 2) + "\n", { mode: 0o600 });
  }

  describe(): string {
    return `local JSON (${this.path})`;
  }
}
