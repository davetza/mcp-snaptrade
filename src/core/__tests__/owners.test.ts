/**
 * Unit tests for the owner-labelling layer (src/core/owners.ts).
 *
 * Covers the v0.2 owner-resolution + filter contract decided at Gate 1:
 *   - unmapped connection -> UNASSIGNED (never an error, row still returned)
 *   - filter is case-insensitive + trim-normalized
 *   - unknown filter value throws UnknownOwnerError (NOT empty result)
 *   - "unassigned" is always a valid filter target
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  canonicalizeOwnerFilter,
  knownOwners,
  matchesOwner,
  resolveOwner,
  UNASSIGNED,
  UnknownOwnerError,
  type OwnerMap,
} from "../owners.js";

const MAP: OwnerMap = {
  "conn-david": "David",
  "conn-alex": "Alex",
};

describe("resolveOwner", () => {
  it("maps a known connection id to its owner", () => {
    assert.equal(resolveOwner("conn-david", MAP), "David");
    assert.equal(resolveOwner("conn-alex", MAP), "Alex");
  });

  it("returns UNASSIGNED for an unmapped connection id", () => {
    assert.equal(resolveOwner("conn-unknown", MAP), UNASSIGNED);
  });

  it("returns UNASSIGNED for undefined connection id (account with no brokerage_authorization)", () => {
    assert.equal(resolveOwner(undefined, MAP), UNASSIGNED);
  });

  it("returns UNASSIGNED against an empty map", () => {
    assert.equal(resolveOwner("conn-david", {}), UNASSIGNED);
  });
});

describe("knownOwners", () => {
  it("returns distinct owner names, sorted", () => {
    assert.deepEqual(knownOwners(MAP), ["Alex", "David"]);
  });

  it("deduplicates when two connections share an owner", () => {
    const m: OwnerMap = { a: "David", b: "David", c: "Alex" };
    assert.deepEqual(knownOwners(m), ["Alex", "David"]);
  });

  it("returns [] for an empty map", () => {
    assert.deepEqual(knownOwners({}), []);
  });
});

describe("canonicalizeOwnerFilter", () => {
  it("returns the canonical label for an exact match", () => {
    assert.equal(canonicalizeOwnerFilter("David", MAP), "David");
  });

  it("is case-insensitive", () => {
    assert.equal(canonicalizeOwnerFilter("alex", MAP), "Alex");
    assert.equal(canonicalizeOwnerFilter("DAVID", MAP), "David");
  });

  it("trims surrounding whitespace", () => {
    assert.equal(canonicalizeOwnerFilter("  Alex  ", MAP), "Alex");
  });

  it("accepts 'unassigned' as a valid filter target", () => {
    assert.equal(canonicalizeOwnerFilter("unassigned", MAP), UNASSIGNED);
    assert.equal(canonicalizeOwnerFilter("UNASSIGNED", MAP), UNASSIGNED);
  });

  it("throws UnknownOwnerError on a typo (does NOT silently return empty)", () => {
    assert.throws(
      () => canonicalizeOwnerFilter("chiarra", MAP),
      (err: Error) => err instanceof UnknownOwnerError,
    );
  });

  it("UnknownOwnerError lists the valid owners", () => {
    try {
      canonicalizeOwnerFilter("bob", MAP);
      assert.fail("expected throw");
    } catch (err) {
      assert.ok(err instanceof UnknownOwnerError);
      assert.deepEqual((err as UnknownOwnerError).validOwners, ["Alex", "David"]);
      assert.match((err as UnknownOwnerError).message, /Alex/);
      assert.match((err as UnknownOwnerError).message, /David/);
    }
  });

  it("UnknownOwnerError against an empty map hints to run set-owner", () => {
    try {
      canonicalizeOwnerFilter("David", {});
      assert.fail("expected throw");
    } catch (err) {
      assert.ok(err instanceof UnknownOwnerError);
      assert.match((err as UnknownOwnerError).message, /none assigned yet/);
    }
  });
});

describe("matchesOwner", () => {
  it("matches identical labels", () => {
    assert.equal(matchesOwner("David", "David"), true);
  });

  it("matches case-insensitively / trimmed", () => {
    assert.equal(matchesOwner("David", "  david "), true);
  });

  it("does not match different owners", () => {
    assert.equal(matchesOwner("David", "Alex"), false);
  });

  it("matches UNASSIGNED rows against an 'unassigned' filter", () => {
    assert.equal(matchesOwner(UNASSIGNED, "unassigned"), true);
  });
});
