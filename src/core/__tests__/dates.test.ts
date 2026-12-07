/**
 * UK tax-year boundary tests. test-engineer Gate 2 P0 — every date-bounded
 * query in the product depends on parseTaxYear and ukTaxYearStart being
 * correct on the 5-April / 6-April boundary and across century rollover.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { parseTaxYear, ukTaxYearStart } from "../dates.js";

describe("parseTaxYear", () => {
  // Format acceptance
  it("accepts YYYY/YY format", () =>
    assert.deepEqual(parseTaxYear("2025/26"), { from: "2025-04-06", to: "2026-04-06" }));
  it("accepts YYYY-YY format", () =>
    assert.deepEqual(parseTaxYear("2025-26"), { from: "2025-04-06", to: "2026-04-06" }));

  // Century rollover — the % 100 modular arithmetic must produce "00" for the year 2000
  it("handles 1999/00 century rollover", () =>
    assert.deepEqual(parseTaxYear("1999/00"), { from: "1999-04-06", to: "2000-04-06" }));

  // End-year consistency guard
  it("rejects non-consecutive end year: 2025/27", () =>
    assert.throws(() => parseTaxYear("2025/27")));
  it("rejects non-consecutive end year: 2025/25", () =>
    assert.throws(() => parseTaxYear("2025/25")));

  // Malformed input
  it("rejects bare year 2025", () => assert.throws(() => parseTaxYear("2025")));
  it("rejects 2025/2026 (4-digit end)", () => assert.throws(() => parseTaxYear("2025/2026")));
  it("rejects empty string", () => assert.throws(() => parseTaxYear("")));
  it("rejects random text", () => assert.throws(() => parseTaxYear("last year")));

  // Boundary pin: half-open contract — `to` is EXCLUSIVE end (2026-04-06), not
  // inclusive 2026-04-05. If anyone "fixes" to 2026-04-05, this test catches it.
  it("to date is 6 April of end year (exclusive end), not 5 April", () => {
    assert.equal(parseTaxYear("2025/26").to, "2026-04-06");
  });
});

describe("ukTaxYearStart", () => {
  // Boundary: 5 April UTC is the LAST day of the previous tax year.
  it("on 5 April returns the previous April-6 start", () => {
    const d = new Date(Date.UTC(2025, 3, 5));
    assert.equal(ukTaxYearStart(d), "2024-04-06");
  });

  // Boundary: 6 April UTC is the first day of the new tax year.
  it("on 6 April returns that year's April-6 start", () => {
    const d = new Date(Date.UTC(2025, 3, 6));
    assert.equal(ukTaxYearStart(d), "2025-04-06");
  });

  // Mid-year sanity: a January date is in the previous-April tax year.
  it("on 1 January returns the prior-April-6 start", () => {
    const d = new Date(Date.UTC(2026, 0, 1));
    assert.equal(ukTaxYearStart(d), "2025-04-06");
  });

  // Mid-year sanity: a December date — still the same April-started tax year.
  it("on 31 December returns the same year's April-6 start", () => {
    const d = new Date(Date.UTC(2025, 11, 31));
    assert.equal(ukTaxYearStart(d), "2025-04-06");
  });
});
