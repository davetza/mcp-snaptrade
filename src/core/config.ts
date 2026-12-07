/**
 * SnapTrade API base URL + signing constants.
 *
 * Both the local stdio MCP and the Cloudflare Worker construct a
 * `SnapTradeConfig` from environment / secrets and pass it into the core
 * client. The `consumerKey` is the master HMAC signing secret — never log it,
 * never include it in error messages.
 */
export interface SnapTradeConfig {
  /** Public-ish SnapTrade partner identifier (e.g. "PERS-..."). */
  clientId: string;
  /** Master HMAC SHA-256 signing secret. Highly sensitive. */
  consumerKey: string;
}

export const SNAPTRADE_API_BASE = "https://api.snaptrade.com/api/v1";

/**
 * Public API host — used to validate that the resolved URL from `snaptrade_api_get`
 * stays on the SnapTrade origin (defense-in-depth against path-traversal escapes).
 */
export const SNAPTRADE_API_ORIGIN = "https://api.snaptrade.com";

/** Required prefix for any path accepted by `snaptrade_api_get`. */
export const SNAPTRADE_API_PATH_PREFIX = "/api/v1/";

/** Header name carrying the base64 HMAC-SHA256 signature. */
export const SIGNATURE_HEADER = "Signature";

/** Header name carrying the integer Unix-seconds timestamp. */
export const TIMESTAMP_HEADER = "Timestamp";
