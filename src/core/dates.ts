/**
 * UK tax year + ISO date helpers.
 *
 * The UK personal tax year runs 6 April → 5 April. Investment queries
 * (dividends, activities) are most useful when defaulted to or filtered by
 * the current tax year.
 */

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** "2025/26" or "2025-26" — last two digits of end year must follow start year. */
export const TAX_YEAR_RE = /^(\d{4})[/-](\d{2})$/;

export function formatISODate(d: Date): string {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function ukTaxYearStart(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  // Month is 0-indexed; April = 3. Tax year boundary is the 6th.
  const boundary = new Date(Date.UTC(year, 3, 6));
  const startYear = now.getTime() >= boundary.getTime() ? year : year - 1;
  return `${startYear}-04-06`;
}

export function daysAgo(n: number, now: Date = new Date()): string {
  const d = new Date(now.getTime());
  d.setUTCDate(d.getUTCDate() - n);
  return formatISODate(d);
}

export function todayISO(now: Date = new Date()): string {
  return formatISODate(now);
}

/**
 * Parse a UK tax-year shortcut into a half-open ISO date range.
 *
 *   parseTaxYear("2025/26") -> { from: "2025-04-06", to: "2026-04-06" }
 *
 * Inclusive of the start date, EXCLUSIVE of the end. Callers filtering with
 * "date >= from AND date < to" handle the 5-April-inclusive / 6-April-exclusive
 * boundary correctly without off-by-one risk on the last day of the tax year.
 *
 * Throws if the input doesn't match TAX_YEAR_RE or the end-year shorthand
 * isn't exactly start+1 (e.g. "2025/27" rejected).
 */
export function parseTaxYear(shortcut: string): { from: string; to: string } {
  const match = TAX_YEAR_RE.exec(shortcut);
  if (!match) {
    throw new Error(
      "Invalid tax year '" + shortcut + "'. Expected format YYYY/YY or YYYY-YY (e.g. '2025/26').",
    );
  }
  const startYear = Number.parseInt(match[1], 10);
  const endShort = Number.parseInt(match[2], 10);
  const expectedEndShort = (startYear + 1) % 100;
  if (endShort !== expectedEndShort) {
    throw new Error(
      "Tax year '" + shortcut + "' end year must follow start year: expected " +
        startYear + "/" + String(expectedEndShort).padStart(2, "0") + ".",
    );
  }
  return { from: startYear + "-04-06", to: (startYear + 1) + "-04-06" };
}
