/**
 * Unit tests for client.ts error classification (`throwForStatus`).
 *
 * test-engineer Gate 2 P1 — the error-classification surface is what every
 * tool handler relies on. A regression here (e.g. 401 silently swallowed,
 * 429 missing Retry-After interpretation) becomes invisible until a live
 * call fails confusingly. These tests are pure over a synthetic
 * `RawApiResult`; no fetch mocking required.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  SnapTradeAuthError,
  SnapTradeBadRequestError,
  SnapTradeRateLimitError,
  SnapTradeUpstreamError,
  throwForStatus,
  type RawApiResult,
} from "../client.js";

function mk(status: number, body = "", headers: Record<string, string> = {}): RawApiResult<unknown> {
  return {
    status,
    bodyText: body,
    headers: new Headers(headers),
  };
}

describe("throwForStatus — success paths", () => {
  it("does not throw on 200", () => {
    assert.doesNotThrow(() => throwForStatus(mk(200), "GET /x"));
  });

  it("does not throw on 201", () => {
    assert.doesNotThrow(() => throwForStatus(mk(201), "POST /x"));
  });

  it("does not throw on 204 (No Content)", () => {
    assert.doesNotThrow(() => throwForStatus(mk(204), "GET /x"));
  });

  it("does not throw on 299 (boundary of 2xx)", () => {
    assert.doesNotThrow(() => throwForStatus(mk(299), "GET /x"));
  });
});

describe("throwForStatus — auth errors", () => {
  it("throws SnapTradeAuthError on 401", () => {
    assert.throws(
      () => throwForStatus(mk(401, '{"detail":"Invalid userSecret"}'), "POST /login"),
      (err: Error) => err instanceof SnapTradeAuthError && err.name === "SnapTradeAuthError",
    );
  });

  it("throws SnapTradeAuthError on 403", () => {
    assert.throws(
      () => throwForStatus(mk(403), "GET /x"),
      (err: Error) => err instanceof SnapTradeAuthError,
    );
  });

  it("does NOT retry — 401/403 surface immediately (no Retry-After consultation)", () => {
    // Sanity check that 401 with Retry-After header doesn't become a rate limit
    assert.throws(
      () => throwForStatus(mk(401, "", { "Retry-After": "30" }), "GET /x"),
      (err: Error) => err instanceof SnapTradeAuthError && !(err instanceof SnapTradeRateLimitError),
    );
  });
});

describe("throwForStatus — rate limit (429)", () => {
  it("parses Retry-After integer", () => {
    try {
      throwForStatus(mk(429, "", { "Retry-After": "30" }), "GET /x");
      assert.fail("expected throw");
    } catch (err) {
      assert.ok(err instanceof SnapTradeRateLimitError);
      assert.equal((err as SnapTradeRateLimitError).retryAfterSeconds, 30);
    }
  });

  it("yields null retryAfterSeconds when Retry-After header is missing", () => {
    try {
      throwForStatus(mk(429), "GET /x");
      assert.fail("expected throw");
    } catch (err) {
      assert.ok(err instanceof SnapTradeRateLimitError);
      assert.equal((err as SnapTradeRateLimitError).retryAfterSeconds, null);
    }
  });

  it("yields null on non-numeric Retry-After (NaN guard)", () => {
    try {
      throwForStatus(mk(429, "", { "Retry-After": "soon" }), "GET /x");
      assert.fail("expected throw");
    } catch (err) {
      assert.ok(err instanceof SnapTradeRateLimitError);
      assert.equal((err as SnapTradeRateLimitError).retryAfterSeconds, null);
    }
  });
});

describe("throwForStatus — upstream / server errors", () => {
  it("throws SnapTradeUpstreamError on 500", () => {
    try {
      throwForStatus(mk(500, "internal error"), "GET /x");
      assert.fail("expected throw");
    } catch (err) {
      assert.ok(err instanceof SnapTradeUpstreamError);
      assert.equal((err as SnapTradeUpstreamError).status, 500);
      assert.match((err as SnapTradeUpstreamError).bodyPreview, /internal error/);
    }
  });

  it("throws SnapTradeUpstreamError on 502", () => {
    assert.throws(
      () => throwForStatus(mk(502), "GET /x"),
      (err: Error) => err instanceof SnapTradeUpstreamError,
    );
  });

  it("throws SnapTradeUpstreamError on 599 (5xx boundary)", () => {
    assert.throws(
      () => throwForStatus(mk(599), "GET /x"),
      (err: Error) => err instanceof SnapTradeUpstreamError,
    );
  });
});

describe("throwForStatus — bad request (400)", () => {
  it("throws SnapTradeBadRequestError on 400", () => {
    try {
      throwForStatus(mk(400, '{"detail":"missing parameter"}'), "POST /login");
      assert.fail("expected throw");
    } catch (err) {
      assert.ok(err instanceof SnapTradeBadRequestError);
      assert.equal((err as SnapTradeBadRequestError).status, 400);
    }
  });
});

describe("throwForStatus — catch-all 4xx", () => {
  it("throws SnapTradeUpstreamError on 404", () => {
    assert.throws(
      () => throwForStatus(mk(404, '{"detail":"not found"}'), "GET /x"),
      (err: Error) => err instanceof SnapTradeUpstreamError && (err as SnapTradeUpstreamError).status === 404,
    );
  });

  it("throws SnapTradeUpstreamError on 410 (deprecated endpoint signal)", () => {
    // /api/v1/activities returned 410 on first live call. The handler should
    // surface it as an upstream error (NOT silently succeed).
    assert.throws(
      () => throwForStatus(mk(410, '{"detail":"endpoint no longer available"}'), "GET /api/v1/activities"),
      (err: Error) => err instanceof SnapTradeUpstreamError && (err as SnapTradeUpstreamError).status === 410,
    );
  });

  it("body preview is truncated to 300 chars", () => {
    const long = "x".repeat(1000);
    try {
      throwForStatus(mk(409, long), "GET /x");
      assert.fail("expected throw");
    } catch (err) {
      assert.ok(err instanceof SnapTradeUpstreamError);
      assert.ok((err as SnapTradeUpstreamError).bodyPreview.length <= 300);
    }
  });
});
