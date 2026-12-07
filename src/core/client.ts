import {
  SIGNATURE_HEADER,
  SNAPTRADE_API_BASE,
  SNAPTRADE_API_ORIGIN,
  SNAPTRADE_API_PATH_PREFIX,
  TIMESTAMP_HEADER,
} from "./config.js";
import type { SnapTradeContext } from "./context.js";
import {
  buildSigningPayload,
  canonicalizeQuery,
  signSnapTradeRequest,
} from "./snaptradeSign.js";

const USER_AGENT = "snaptrade-mcp/0.1.0";

// ============================================================
// Typed errors — mapped from response status / SnapTrade error shapes
// ============================================================

/** No `{userId, userSecret}` in storage. Caller must run `snaptrade_setup`. */
export class SnapTradeNotRegisteredError extends Error {
  readonly name = "SnapTradeNotRegisteredError" as const;
  constructor(
    message = "SnapTrade user is not registered for this deployment. Run `snaptrade_setup` first.",
  ) {
    super(message);
  }
}

/**
 * The user is registered but the broker connection (`disabled: true` on
 * SnapTrade's `/connections` payload, OR a 428-style explicit signal from a
 * data endpoint) needs to be re-linked. Caller should run
 * `snaptrade_setup({ reconnect_connection_id })`.
 */
export class SnapTradeConnectionDisabledError extends Error {
  readonly name = "SnapTradeConnectionDisabledError" as const;
  constructor(
    public readonly connectionId: string | null,
    message?: string,
  ) {
    super(
      message ??
        `SnapTrade reports a broker connection requires reconnection${
          connectionId ? ` (id=${connectionId})` : ""
        }. Run snaptrade_setup with reconnect_connection_id to fix.`,
    );
  }
}

/** 401/403 from SnapTrade. Usually means signature mismatch or invalid userSecret. */
export class SnapTradeAuthError extends Error {
  readonly name = "SnapTradeAuthError" as const;
  constructor(message: string) {
    super(message);
  }
}

export class SnapTradeRateLimitError extends Error {
  readonly name = "SnapTradeRateLimitError" as const;
  constructor(
    public readonly retryAfterSeconds: number | null,
    message: string,
  ) {
    super(message);
  }
}

export class SnapTradeBadRequestError extends Error {
  readonly name = "SnapTradeBadRequestError" as const;
  constructor(
    public readonly status: number,
    public readonly bodyPreview: string,
    message: string,
  ) {
    super(message);
  }
}

export class SnapTradeUpstreamError extends Error {
  readonly name = "SnapTradeUpstreamError" as const;
  constructor(
    public readonly status: number,
    public readonly bodyPreview: string,
    message: string,
  ) {
    super(message);
  }
}

// ============================================================
// Internal: signed request execution
// ============================================================

/**
 * Shape returned by the internal request executor. Exported (with the
 * `throwForStatus` classifier below) so unit tests can construct synthetic
 * RawApiResult objects without mocking `fetch`. Both are stable internal API.
 */
export interface RawApiResult<T> {
  status: number;
  data?: T;
  bodyText: string;
  headers: Headers;
}

/**
 * Execute a single signed request against SnapTrade. Caller supplies path,
 * extra query params (clientId + timestamp are injected here), and an
 * optional body.
 *
 * Path-traversal containment (S4 defense-in-depth): the path is resolved
 * against SNAPTRADE_API_BASE; the resulting URL must stay on the SnapTrade
 * origin and within /api/v1/. Zod schemas reject `..` segments at the model
 * boundary; this is the second line.
 */
async function executeSigned<T>(
  ctx: SnapTradeContext,
  method: "GET" | "POST",
  path: string,
  extraQuery: Record<string, string | number | undefined>,
  body: unknown,
): Promise<RawApiResult<T>> {
  if (!path.startsWith("/")) {
    throw new Error(`Path must start with '/'; got: ${path}`);
  }
  const resolved = new URL(path, `${SNAPTRADE_API_ORIGIN}/`);
  if (resolved.origin !== SNAPTRADE_API_ORIGIN) {
    throw new Error(`Resolved URL escaped SnapTrade origin: ${resolved.origin}`);
  }
  if (!resolved.pathname.startsWith(SNAPTRADE_API_PATH_PREFIX)) {
    throw new Error(
      `Resolved path escaped ${SNAPTRADE_API_PATH_PREFIX} prefix: ${resolved.pathname}`,
    );
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const queryRecord: Record<string, string | number | undefined> = {
    ...extraQuery,
    clientId: ctx.config.clientId,
    timestamp,
  };
  const canonicalQuery = canonicalizeQuery(queryRecord);

  const signingPayload = buildSigningPayload({
    path: resolved.pathname,
    query: canonicalQuery,
    content: body ?? null,
  });

  const signature = await signSnapTradeRequest(ctx.config.consumerKey, signingPayload);

  const finalUrl = `${resolved.origin}${resolved.pathname}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": USER_AGENT,
    [SIGNATURE_HEADER]: signature,
    [TIMESTAMP_HEADER]: String(timestamp),
  };
  let payload: string | undefined;
  if (body !== undefined && body !== null) {
    headers["Content-Type"] = "application/json";
    // CRITICAL: serialize the body with the SAME canonical (sorted-key)
    // representation we just signed. If we re-stringified with default
    // JSON.stringify here, the on-wire body could disagree with the signed
    // payload's `content` field and SnapTrade would reject the signature.
    // We extract it from the signing payload to keep them in lock-step.
    const reparsed = JSON.parse(signingPayload) as { content: unknown };
    payload = JSON.stringify(reparsed.content);
  }

  const response = await fetch(finalUrl, { method, headers, body: payload });

  // Body size cap (security audit P2). SnapTrade responses are JSON and small
  // in practice, but `snaptrade_api_get` hands the LLM enough rope to hit any
  // /api/v1/* path. Refuse anything claiming to be >5MB by Content-Length;
  // truncate-on-read defense for chunked responses is a separate hardening.
  const declaredLen = response.headers.get("content-length");
  if (declaredLen && Number.parseInt(declaredLen, 10) > 5_000_000) {
    throw new SnapTradeUpstreamError(
      response.status,
      `(content-length ${declaredLen})`,
      `SnapTrade response too large (Content-Length ${declaredLen} bytes; cap is 5MB).`,
    );
  }
  const bodyText = await response.text();
  let data: T | undefined;
  if (bodyText.length > 0 && response.headers.get("content-type")?.includes("application/json")) {
    try {
      data = JSON.parse(bodyText) as T;
    } catch {
      /* surface as upstream error below */
    }
  }
  return { status: response.status, data, bodyText, headers: response.headers };
}

/** Throw the appropriate typed error if `result` is non-2xx. Returns nothing on success. Exported for unit testing. */
export function throwForStatus(result: RawApiResult<unknown>, contextLabel: string): void {
  if (result.status >= 200 && result.status < 300) return;
  const preview = result.bodyText.slice(0, 300);

  if (result.status === 401 || result.status === 403) {
    throw new SnapTradeAuthError(
      `SnapTrade auth/signature rejected (${result.status}) on ${contextLabel}: ${preview.slice(0, 200)}`,
    );
  }
  if (result.status === 429) {
    const retryAfter = result.headers.get("retry-after");
    const seconds = retryAfter ? Number.parseInt(retryAfter, 10) : null;
    throw new SnapTradeRateLimitError(
      Number.isFinite(seconds as number) ? (seconds as number) : null,
      `SnapTrade rate-limit (429) on ${contextLabel}. ${retryAfter ? `Retry after ${retryAfter}s.` : "No Retry-After header."}`,
    );
  }
  if (result.status >= 500) {
    throw new SnapTradeUpstreamError(
      result.status,
      preview,
      `SnapTrade upstream error ${result.status} on ${contextLabel}.`,
    );
  }
  if (result.status === 400) {
    throw new SnapTradeBadRequestError(
      result.status,
      preview,
      `SnapTrade rejected request on ${contextLabel}: ${preview.slice(0, 200)}`,
    );
  }
  // Catch-all for other 4xx (404, 409, etc.) — surface as upstream so the model
  // sees the body.
  throw new SnapTradeUpstreamError(
    result.status,
    preview,
    `SnapTrade returned ${result.status} on ${contextLabel}: ${preview.slice(0, 200)}`,
  );
}

// ============================================================
// Public API
// ============================================================

/**
 * Single-retry sleep before a second attempt. PM acceptance criterion (qa-analyst
 * Gate 2 gap #1): on a 5xx, retry exactly once after 1s, then surface the error.
 * Only used by apiGet — apiPost intentionally does NOT retry because POSTs in
 * this codebase have non-trivial side effects (registerUser rotates userSecret,
 * login mints a portal URL with TTL).
 */
const RETRY_BACKOFF_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Signed GET against SnapTrade. Caller supplies the path and any extra query
 * params (userId, userSecret, etc.). `clientId` + `timestamp` are injected
 * automatically. The body is always null for GET.
 *
 * Single retry on 5xx (PM edge case #9): if the first call returns a 5xx,
 * sleep 1s and try once more. On the second 5xx, surface a SnapTradeUpstreamError.
 * 401/403/429 are NOT retried — they're surfaced immediately so the caller can
 * react (re-auth, back off, etc.).
 *
 * Returns the parsed JSON response. Throws a typed error subclass on any
 * non-2xx status.
 */
export async function apiGet<T>(
  ctx: SnapTradeContext,
  path: string,
  extraQuery: Record<string, string | number | undefined> = {},
): Promise<T> {
  let result = await executeSigned<T>(ctx, "GET", path, extraQuery, null);
  if (result.status >= 500 && result.status <= 599) {
    ctx.logger.warn(`SnapTrade ${result.status} on GET ${path}; retrying once after ${RETRY_BACKOFF_MS}ms.`);
    await sleep(RETRY_BACKOFF_MS);
    result = await executeSigned<T>(ctx, "GET", path, extraQuery, null);
  }
  throwForStatus(result, `GET ${path}`);
  if (!result.data) {
    throw new SnapTradeUpstreamError(
      result.status,
      result.bodyText.slice(0, 300),
      `SnapTrade returned non-JSON or empty body on GET ${path} (status ${result.status}).`,
    );
  }
  return result.data;
}

/**
 * Signed POST. Used for `registerUser` and `login` (Connection Portal URL).
 * Body is JSON-serialised; the on-wire bytes are guaranteed to match the
 * `content` field of the signing payload (sorted keys at every level).
 */
export async function apiPost<T>(
  ctx: SnapTradeContext,
  path: string,
  body: unknown,
  extraQuery: Record<string, string | number | undefined> = {},
): Promise<T> {
  const result = await executeSigned<T>(ctx, "POST", path, extraQuery, body);
  throwForStatus(result, `POST ${path}`);
  if (!result.data) {
    throw new SnapTradeUpstreamError(
      result.status,
      result.bodyText.slice(0, 300),
      `SnapTrade returned non-JSON or empty body on POST ${path} (status ${result.status}).`,
    );
  }
  return result.data;
}

/** Read-only status. Does not call SnapTrade; only checks the local user store. */
export async function peekUserStatus(
  ctx: SnapTradeContext,
): Promise<{ registered: boolean; userId: string | null; storeDescription: string }> {
  const user = await ctx.userStore.loadUser();
  if (!user) {
    return { registered: false, userId: null, storeDescription: ctx.userStore.describe() };
  }
  return {
    registered: true,
    userId: user.userId,
    storeDescription: ctx.userStore.describe(),
  };
}
