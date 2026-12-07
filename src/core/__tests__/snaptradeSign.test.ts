/**
 * Self-tests for the SnapTrade HMAC signer.
 *
 * Strategy (per architect ADR-034 revision):
 *   1. Independent assertions on each canonicalisation primitive
 *      (`sortObjectKeys`, `canonicalizeQuery`, `buildSigningPayload`) — these
 *      catch regressions in the canonical-string construction.
 *   2. Cross-implementation check: every fixture's payload is HMAC-signed
 *      with Node's `crypto.createHmac` AND with our Web Crypto
 *      `signSnapTradeRequest`, and the two must agree. This proves the
 *      algorithm is identical across the two runtimes we target.
 *   3. Output-shape sanity: signatures are valid base64 of exactly 32 bytes
 *      (HMAC-SHA256 digest length).
 *
 * What this DOES NOT cover, and is the release gate before deploy:
 *   - Validation against SnapTrade's request-signature debug endpoint with a
 *     real consumer key. ADR-034 makes that a manual ship-block.
 *
 * Runner: `node --test --import tsx` (configured in package.json `npm test`).
 */
import { strict as assert } from "node:assert";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import {
  buildSigningPayload,
  canonicalizeQuery,
  signSnapTradeRequest,
  sortObjectKeys,
} from "../snaptradeSign.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

interface SigningInput {
  path: string;
  query: string;
  content: unknown;
}

interface FixtureVector {
  name: string;
  input?: SigningInput;
  input_query_record?: Record<string, string>;
  expected_canonical_query?: string;
  expected_canonical_payload?: string;
}

interface FixtureFile {
  test_consumer_key: string;
  vectors: FixtureVector[];
}

const fixtures = JSON.parse(
  readFileSync(join(__dirname, "snaptradeSign.fixtures.json"), "utf8"),
) as FixtureFile;

/** Independent reference signer using Node crypto — must agree with our Web Crypto impl. */
function nodeSign(consumerKey: string, payload: string): string {
  return createHmac("sha256", consumerKey).update(payload).digest("base64");
}

describe("sortObjectKeys", () => {
  it("returns primitives unchanged", () => {
    assert.equal(sortObjectKeys(null), null);
    assert.equal(sortObjectKeys(42), 42);
    assert.equal(sortObjectKeys("hello"), "hello");
    assert.equal(sortObjectKeys(true), true);
  });

  it("sorts object keys alphabetically", () => {
    const result = sortObjectKeys({ z: 1, a: 2, m: 3 });
    assert.deepEqual(Object.keys(result as object), ["a", "m", "z"]);
  });

  it("recurses into nested objects", () => {
    const result = sortObjectKeys({
      z: { z_inner: 1, a_inner: 2 },
      a: 3,
    });
    assert.deepEqual(Object.keys(result as object), ["a", "z"]);
    assert.deepEqual(
      Object.keys((result as Record<string, object>).z),
      ["a_inner", "z_inner"],
    );
  });

  it("preserves array order, but sorts keys inside array elements", () => {
    const result = sortObjectKeys([{ z: 1, a: 2 }, { b: 3 }]) as Array<Record<string, unknown>>;
    assert.equal(result.length, 2);
    assert.deepEqual(Object.keys(result[0]), ["a", "z"]);
    assert.deepEqual(Object.keys(result[1]), ["b"]);
  });

  it("does not mutate input", () => {
    const input = { z: 1, a: 2 };
    sortObjectKeys(input);
    assert.deepEqual(Object.keys(input), ["z", "a"]);
  });
});

describe("canonicalizeQuery", () => {
  it("sorts plain record by key alphabetically", () => {
    const out = canonicalizeQuery({ b: "2", a: "1", c: "3" });
    assert.equal(out, "a=1&b=2&c=3");
  });

  it("URL-encodes both keys and values", () => {
    const out = canonicalizeQuery({ "needs space": "v/v", k: "a&b" });
    // Encoded: 'k' < 'n' alphabetically (n=110, k=107) — k first, then needs%20space
    assert.equal(out, "k=a%26b&needs%20space=v%2Fv");
  });

  it("omits undefined values", () => {
    const out = canonicalizeQuery({ a: "1", b: undefined, c: "3" });
    assert.equal(out, "a=1&c=3");
  });

  it("accepts URLSearchParams", () => {
    const params = new URLSearchParams();
    params.set("b", "2");
    params.set("a", "1");
    assert.equal(canonicalizeQuery(params), "a=1&b=2");
  });

  it("matches the fixture's expected_canonical_query", () => {
    const vec = fixtures.vectors.find((v) => v.expected_canonical_query !== undefined);
    assert.ok(vec?.input_query_record && vec.expected_canonical_query, "fixture missing");
    assert.equal(canonicalizeQuery(vec.input_query_record), vec.expected_canonical_query);
  });
});

describe("buildSigningPayload", () => {
  it("produces a stable JSON string with {content, path, query} top-level keys", () => {
    const payload = buildSigningPayload({
      path: "/api/v1/test",
      query: "b=2&a=1",
      content: null,
    });
    const parsed = JSON.parse(payload);
    assert.deepEqual(Object.keys(parsed), ["content", "path", "query"]);
    assert.equal(parsed.content, null);
    assert.equal(parsed.path, "/api/v1/test");
    assert.equal(parsed.query, "b=2&a=1");
  });

  it("normalises undefined content to JSON null", () => {
    const payload = buildSigningPayload({ path: "/", query: "", content: undefined });
    assert.equal(JSON.parse(payload).content, null);
  });

  it("recursively sorts nested body keys", () => {
    const vec = fixtures.vectors.find((v) => v.expected_canonical_payload !== undefined);
    assert.ok(vec?.input && vec.expected_canonical_payload, "fixture missing");
    const payload = buildSigningPayload(vec.input);
    assert.equal(payload, vec.expected_canonical_payload);
  });
});

describe("signSnapTradeRequest (Web Crypto) matches Node crypto.createHmac", () => {
  const consumerKey = fixtures.test_consumer_key;

  for (const vector of fixtures.vectors) {
    if (!vector.input) continue;
    it(`agrees with Node crypto for: ${vector.name}`, async () => {
      const payload = buildSigningPayload(vector.input!);
      const webCryptoSig = await signSnapTradeRequest(consumerKey, payload);
      const nodeSig = nodeSign(consumerKey, payload);
      assert.equal(webCryptoSig, nodeSig);
    });
  }

  it("output is non-empty base64 of exactly 32 decoded bytes (SHA-256 digest length)", async () => {
    const sig = await signSnapTradeRequest(consumerKey, "anything");
    assert.match(sig, /^[A-Za-z0-9+/=]+$/);
    // base64 of 32 bytes is exactly 44 chars with trailing '='
    assert.equal(sig.length, 44);
    assert.equal(Buffer.from(sig, "base64").length, 32);
  });
});

describe("regression catch — sortObjectKeys is in fact called", () => {
  it("fails fast if buildSigningPayload ever stops sorting (canary)", () => {
    const payload = buildSigningPayload({
      path: "/p",
      query: "",
      content: { z: 1, a: 2 },
    });
    // If sortObjectKeys were bypassed, "z" would appear before "a" inside content.
    const aIdx = payload.indexOf('"a":');
    const zIdx = payload.indexOf('"z":');
    assert.ok(aIdx > -1 && zIdx > -1 && aIdx < zIdx, `Expected 'a' before 'z' in: ${payload}`);
  });
});
