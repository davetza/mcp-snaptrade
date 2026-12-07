/**
 * SnapTrade HMAC-SHA256 request signing.
 *
 * Per https://docs.snaptrade.com/docs/request-signatures (validated 2026-05-21):
 *
 *   1. Build the canonical signing payload — JSON-encoded
 *      `{"content": <body or null>, "path": <pathname>, "query": <canonical query>}`
 *      with ALL object keys at ALL depths sorted alphabetically.
 *   2. HMAC-SHA256(consumerKey, signingPayload).
 *   3. Base64-encode the 32-byte digest.
 *   4. Send it in the `Signature` HTTP header.
 *
 * Architect ADR-034 flagged canonicalisation fragility as the #1 risk: small
 * formatting differences produce a totally different signature, and
 * JSON.stringify on a literal object does NOT sort keys. This file's
 * `sortObjectKeys` walks the value recursively and reorders before stringifying.
 *
 * Self-tests in `__tests__/snaptradeSign.test.ts` cross-validate Web Crypto
 * (`crypto.subtle`) against Node's `crypto.createHmac` for the same input.
 * Before going live, run SnapTrade's request-signature debug endpoint with a
 * known consumer key + payload to confirm our base64 matches theirs.
 */

const TEXT_ENCODER = new TextEncoder();

/**
 * Recursively walk a JSON-serializable value and sort object keys
 * alphabetically. Arrays are NOT reordered (array order is semantically
 * meaningful in API payloads); object keys ARE sorted at every depth.
 *
 * Returns a fresh value; does not mutate input.
 */
export function sortObjectKeys(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sortObjectKeys);
  const src = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(src).sort()) {
    sorted[k] = sortObjectKeys(src[k]);
  }
  return sorted;
}

/**
 * Build the canonical signing payload string for a SnapTrade request.
 *
 * Inputs:
 *   - path:    pathname WITHOUT scheme or host, with leading slash
 *              (e.g. "/api/v1/snapTrade/listUserAccounts")
 *   - query:   the canonical query string (NOT including leading '?'),
 *              keys alphabetically sorted. Pass through `canonicalizeQuery`
 *              if you have an unordered source.
 *   - content: the JSON body for POST/PUT/DELETE, or `null`/`undefined` for
 *              GET/HEAD/DELETE-without-body. JSON-encoded with sorted keys
 *              recursively.
 *
 * Output: the JSON-stringified canonical object, ready to feed into HMAC.
 */
export function buildSigningPayload(params: {
  path: string;
  query: string;
  content: unknown;
}): string {
  // Normalise: a missing body is represented as JSON `null` (not omitted), to
  // match SnapTrade's documented payload shape. `sortObjectKeys` then orders
  // {content, path, query} alphabetically (they already are, but be explicit).
  const normalisedContent = params.content === undefined ? null : params.content;
  return JSON.stringify(
    sortObjectKeys({
      content: normalisedContent,
      path: params.path,
      query: params.query,
    }),
  );
}

/**
 * Canonicalize a query source into the form SnapTrade's signing payload
 * expects: alphabetical-sorted keys joined with '&', each value URL-encoded.
 *
 * Accepts either a plain record (omits `undefined` values) or a
 * URLSearchParams; both are reduced to (key, stringified-value) pairs and
 * lexicographically sorted by key.
 */
export function canonicalizeQuery(
  query: Record<string, string | number | boolean | undefined> | URLSearchParams,
): string {
  const entries: [string, string][] = [];
  if (query instanceof URLSearchParams) {
    // Use forEach for maximum environment compatibility — Workers' URLSearchParams
    // type sometimes omits the Symbol.iterator declaration that DOM lib provides.
    query.forEach((value, key) => entries.push([key, value]));
  } else {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined) continue;
      entries.push([k, String(v)]);
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}

/**
 * HMAC-SHA256(consumerKey, payload) → base64.
 *
 * Uses Web Crypto API (`crypto.subtle`), which is native in:
 *   - Node 20+      (the local stdio runtime)
 *   - Cloudflare Workers (the deployed Worker runtime)
 *
 * Dual-runtime support is the reason we don't use Node's `crypto.createHmac`
 * directly — `crypto.subtle` works in both environments without a polyfill.
 */
export async function signSnapTradeRequest(
  consumerKey: string,
  payload: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    TEXT_ENCODER.encode(consumerKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, TEXT_ENCODER.encode(payload));
  return arrayBufferToBase64(digest);
}

/**
 * Convert an ArrayBuffer to a base64 string using `btoa`.
 *
 * Both Node 20+ and Workers expose `btoa` globally. The intermediate
 * binary-string trick is safe here because SHA-256 produces exactly 32 bytes
 * (well below `String.fromCharCode`'s argument-count danger zone), and HMAC
 * output bytes are arbitrary 0–255 values so we must build the binary string
 * one charCode at a time (not via Buffer.from / utf-8 decode).
 */
function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}
