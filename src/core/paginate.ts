/**
 * Generic row-cap helper for SnapTrade list responses.
 *
 * Unlike FreeAgent (per-page=N + page=K), most SnapTrade endpoints return all
 * matching rows in one response — they're inherently bounded (number of
 * accounts, positions per account, etc.). For `/activities` the date range is
 * the natural bound. We therefore don't need pagination machinery, but we DO
 * still want a soft row cap with a truncation flag so the model gets a clear
 * signal when output is cut.
 *
 * If a future SnapTrade endpoint paginates, add the offset/limit handling here.
 */

export interface CapOptions {
  /** Soft row cap. Default 500. Sets truncated=true if reached. */
  maxResults?: number;
}

export interface CappedResult<TItem> {
  items: TItem[];
  truncated: boolean;
  /** Always 1 today (single-call responses). Reserved for future pagination. */
  pages_fetched: number;
}

const DEFAULT_MAX_RESULTS = 500;

export function applyCap<T>(items: T[], opts: CapOptions = {}): CappedResult<T> {
  const cap = opts.maxResults ?? DEFAULT_MAX_RESULTS;
  if (items.length <= cap) {
    return { items, truncated: false, pages_fetched: 1 };
  }
  return { items: items.slice(0, cap), truncated: true, pages_fetched: 1 };
}
