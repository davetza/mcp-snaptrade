# mcp-snaptrade

> I built this for myself and I run it every day. The code is here as a reference. Hostnames, IDs and email addresses are placeholders, so set your own before you deploy.

Read-only MCP server wrapping the [SnapTrade](https://snaptrade.com/) REST API. Built to give Claude (Cowork + Claude Code) read access to UK brokerage accounts via SnapTrade's brokerage data aggregation.

**v0.2.0** — adds multi-account-holder support: a second broker connection (e.g. a spouse's) under the same SnapTrade user, with every account/balance/position/activity/dividend row tagged by `owner` and an optional `owner` filter on the list tools. See "Multiple account holders" below + ADR-043.

**v0.1.0** — Cloudflare Worker deployment is an **OAuth 2.1 protected MCP server** per the [MCP authorization spec](https://modelcontextprotocol.io/specification/draft/basic/authorization). Pattern cloned verbatim from [`freeagent-mcp`](https://github.com/davetza/mcp-freeagent) v0.3 — the security posture (PKCE-S256, DCR + rate limit, admin-gated `/authorize`, HSTS preload, workers_dev=false) is inherited unchanged. The deltas are documented in ADR-034.

|                              | Local stdio                                        | Cloudflare Worker                                                |
| ---------------------------- | -------------------------------------------------- | ---------------------------------------------------------------- |
| **Use case**                 | Claude Code on this Mac                            | Cowork, claude.ai connectors, mobile, anywhere remote            |
| **Transport**                | MCP stdio                                          | MCP Streamable HTTP (`POST /mcp`, JSON response mode)            |
| **MCP auth**                 | implicit (stdio)                                   | **OAuth 2.1** (DCR + PKCE-S256 + rotating refresh)               |
| **SnapTrade upstream auth**  | HMAC-SHA256 signed REST                            | HMAC-SHA256 signed REST (same)                                   |
| **`{userId, userSecret}` storage** | macOS Keychain                                | Cloudflare KV (`SNAPTRADE_KV`)                                   |
| **OAuth state / clients / tokens** | n/a                                          | Cloudflare KV (`OAUTH_KV`)                                       |
| **Identity gate**            | OS-level (only your processes can read stdio)      | Pre-shared `ADMIN_SECRET` on `/authorize`                         |
| **Entry**                    | `dist/local/index.js`                              | `worker/src/index.ts` via Wrangler                                |

## What changed vs. freeagent-mcp

ADR-034 records the per-file deltas. Highlights:

- **Upstream auth model is HMAC, not OAuth.** No refresh tokens, no in-isolate auth mutex, no token-rotation race. `SnapTradeContext` carries `{clientId, consumerKey}` instead of FreeAgent's `{clientId, clientSecret, redirectUri}`.
- **No inner OAuth callback.** SnapTrade's Connection Portal redirects the user's browser to a static `/connected` page on this Worker; no callback processing happens server-side. `worker/src/oauth/freeagentCallback.ts` and `worker/src/upstream/signedState.ts` are deleted, and `STATE_SIGNING_SECRET` is removed from the secret list.
- **`UserStore`, not `TokenStore`.** Single KV key `snaptrade:user` holding `{userId, userSecret}`. Write-once-never-rotated; KV eventual consistency is a non-issue here (unlike FreeAgent's refresh-token rotation race).
- **`snaptrade_setup` is idempotent.** Calling SnapTrade's `registerUser` a second time rotates `userSecret` and orphans every previously-linked broker connection - the implementation always checks the UserStore first.

## Architecture

```
                          /-- /.well-known/oauth-authorization-server  (RFC 8414, library)
                          |-- /.well-known/oauth-protected-resource    (RFC 9728, library)
                          |-- /oauth/register   (RFC 7591 DCR, library)
                          |-- /oauth/token      (token issuance + rotation, library)
Client (Cowork etc.) -->  |-- /authorize        (consent UI, admin-gated - app code)
                          |-- /connected        (SnapTrade Connection Portal landing - app code)
                          \-- /mcp              (apiHandler - only entered with valid token)
                                                |
                                                v
                                  worker's SnapTradeContext
                                  reads SNAPTRADE_KV -> HMAC-signs -> calls api.snaptrade.com
```

Built on [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider) v0.7.0 (pinned exact). The library owns the OAuth machinery; the app owns the admin-gated consent screen + the SnapTrade signed-REST client.

### Security posture (v0.1)

- **OAuth 2.1 + PKCE-S256 required** - `allowPlainPKCE: false`.
- **Refresh tokens auto-rotate** via the library's two-token sliding window. Stolen access tokens expire in 1h.
- **`/authorize` admin gate** - `?admin=<ADMIN_SECRET>` constant-time-compared. Without the secret, the consent flow renders an instruction page and never calls `completeAuthorization()`. Missing and wrong are indistinguishable.
- **Top-level response headers on every endpoint** - `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. Auth pages add `Cache-Control: no-store`, `X-Frame-Options: DENY`, and CSP `script-src 'none'; frame-ancestors 'none'`.
- **No static bearer auth path; no `workers.dev` back-door.** `workers_dev = false` in wrangler.toml.
- **HMAC signing is canonicalised carefully.** Object keys are recursively sorted before stringifying; signature is base64 of HMAC-SHA256 over the canonical payload. See `src/core/snaptradeSign.ts` + tests.
- **`SNAPTRADE_CONSUMER_KEY` is the master HMAC secret.** Leak = full impersonation of every SnapTrade user under the clientId. Stored only as a Wrangler secret; never logged.
- **Path traversal contained** - `snaptrade_api_get` rejects `..` segments via Zod and the client resolves the URL against `api.snaptrade.com`, then verifies origin + `/api/v1/` prefix before fetching.
- **Single-tenant** - every issued OAuth client binds to the same SnapTrade `{userId, userSecret}` bundle. Multi-user is explicitly out of scope.
- **Read-only by construction** - only GET tools are registered; `snaptrade_api_get` is GET-only.

## Project layout

```
snaptrade-mcp/
+-- src/
|   +-- core/                         # Transport-agnostic; used by BOTH deployments.
|   |   +-- client.ts                 #   Signed apiGet + apiPost + typed errors
|   |   +-- config.ts                 #   SnapTradeConfig + URL/header constants
|   |   +-- context.ts                #   SnapTradeContext bundle
|   |   +-- dates.ts                  #   UK tax-year helpers + parseTaxYear shortcut
|   |   +-- log.ts                    #   Logger interface
|   |   +-- paginate.ts               #   applyCap (simple row-cap helper)
|   |   +-- schemas.ts                #   Zod schemas for the 10 tool inputs
|   |   +-- snaptradeAuth.ts          #   registerUser + Connection Portal URL
|   |   +-- snaptradeSign.ts          #   HMAC-SHA256 signer with sortedStringify
|   |   +-- toolRegistry.ts           #   buildToolRegistry(ctx, setupHandler)
|   |   +-- userStore.ts              #   UserStore interface
|   |   +-- tools/                    #   The 10 tool handlers
|   |   +-- __tests__/                #   Signer self-tests (npm test -> 18/18)
|   +-- local/                        # Local stdio deployment
|       +-- index.ts                  #   Entry: MCP stdio + CLI (setup | status | help)
|       +-- keychainStore.ts          #   UserStore impl backed by @napi-rs/keyring
|       +-- log.ts                    #   stderr logger
|       +-- setupCli.ts               #   Browser-open + portal URL flow
+-- worker/                           # Cloudflare Worker - OAuth-protected MCP
    +-- wrangler.toml
    +-- tsconfig.json
    +-- src/
        +-- index.ts                  #   Composition root: new OAuthProvider({...})
        +-- env.ts                    #   Env type (bindings + secrets)
        +-- buildContext.ts           #   Per-request SnapTradeContext factory
        +-- html.ts                   #   Generic HTML response helpers
        +-- log.ts                    #   console.log logger
        +-- upstream/
        |   +-- userStore.ts          #   UserStore impl backed by SNAPTRADE_KV
        +-- oauth/
        |   +-- authorize.ts          #   defaultHandler: routes /authorize + /connected + /
        |   +-- adminGate.ts          #   constant-time admin-secret check + URL redaction
        |   +-- consent.ts            #   HTML pages: admin-required + consent
        |   +-- connected.ts          #   SnapTrade Connection Portal landing page
        +-- mcp/
            +-- handler.ts            #   apiHandler: MCP transport + tool dispatch
```

## Tool surface

| Tool | What it does |
|---|---|
| `snaptrade_setup` | Idempotent user-registration + Connection Portal URL (5-min expiry). Pass `reconnect_connection_id` to skip the broker picker. |
| `snaptrade_status` | Four-state health: `not_registered` / `connected` / `connection_broken` / `registered_but_unreachable`. The fourth state covers transient network failures to SnapTrade. Surfaces disabled connection IDs. |
| `snaptrade_list_connections` | All broker connections; each row has an `owner` label + a `disabled` flag, plus a top-level `any_unassigned` flag. Optional `owner` filter. |
| `snaptrade_list_accounts` | All linked brokerage accounts, each tagged with an `owner` label. Optional `owner` filter. |
| `snaptrade_get_account_holdings` | Single-account snapshot: balances + positions + option positions + orders + total_value + the account's `owner` label. |
| `snaptrade_list_balances` | Cash balances per account (with `owner` label), per currency. Never silently aggregates across currencies. Optional `owner` filter. |
| `snaptrade_list_positions` | Holdings per account, each tagged with `owner`. `cost_basis_available: false` when SnapTrade doesn't return `average_purchase_price` (never silently zeroed). Optional `owner` filter. |
| `snaptrade_list_activities` | Transactions, each tagged with `owner`. Accepts `from`/`to` OR `tax_year: 'YYYY/YY'` shortcut, optional `account_id`, `owner`, and `types` filters. Default last 90d, 500-row soft cap. |
| `snaptrade_get_dividends` | UK-tax-year dividend listing with per-currency, per-account AND per-owner totals. Optional `owner` filter. `convert_to: 'GBP'` only aggregates when every dividend is already in GBP. |
| `snaptrade_api_get` | Read-only escape hatch for any `/api/v1/*` path. `clientId` + `timestamp` are always injected; `userId` + `userSecret` are injected when the path starts with one of the allowlisted user-scoped prefixes (`/api/v1/accounts`, `/api/v1/authorizations`, `/api/v1/activities`, `/api/v1/brokerages`, `/api/v1/snapTrade/`). |

## Multiple account holders (v0.2)

This MCP stays **single SnapTrade user** (ADR-034) but that user can hold multiple broker connections. A second person's broker login is a separate connection (SnapTrade only de-dupes when the *same* credentials are re-linked), so David's and Alex's accounts coexist under one SnapTrade user — and stay on the **free tier** (billing is per connected user, not per connection).

SnapTrade exposes no account-holder name, so ownership is a deliberate **connection-ID → owner** map (`brokerage_authorization` is the grouping key; all of one person's accounts share their connection ID). The map is stored separately from the user record (KV key `snaptrade:owners` on the Worker; `~/.cloudflare/snaptrade-mcp-owners.json` locally) so editing a label never rewrites the write-once `userSecret` (ADR-043).

Every list/activity/dividend row carries an `owner` field (`"David"`, `"Alex"`, or `"unassigned"`). The list tools accept an optional `owner` filter (case-insensitive; an unknown value errors with the valid options rather than silently returning empty).

### Linking a second person + labelling

```bash
# 1. Mint a Connection Portal URL and have the SECOND person log into THEIR broker + 2FA:
node dist/local/index.js setup            # opens the Portal in a browser

# 2. After they finish, list connections to find the new connection id:
node dist/local/index.js owners           # shows each connection, its accounts, current label

# 3. Assign owners (writes the local map AND pushes to the Worker KV so Cowork sees it):
node dist/local/index.js set-owner <david-connection-id>  "David"
node dist/local/index.js set-owner <alex-connection-id> "Alex"

# 4. Verify:
node dist/local/index.js owners           # both connections now labelled, no "unassigned"
```

From Claude/Cowork: `snaptrade_list_accounts` shows each account's owner; `snaptrade_get_dividends({ owner: "Alex" })` returns only Alex's.

**Reconnect caveat:** if a connection is disabled and re-linked, SnapTrade may issue a *new* connection ID, orphaning its label (its rows show `"unassigned"` until you re-run `set-owner`). `snaptrade_list_connections` sets `any_unassigned: true` to surface this. Future hardening (deferred): key the map by the stable `meta.identifier` hash instead of connection ID.

## Build status

Run before deploying:

```bash
npm install                # one-time
npm run build              # root TypeScript -> dist/
npm run worker:typecheck   # Worker TypeScript (no emit; --noEmit)
npm test                   # signer self-tests (cross-validates Web Crypto vs Node crypto)
```

All three must pass clean (verified 2026-05-21 — **81 tests green** across snaptradeSign / dates / client / schemas; both `tsc` invocations exit 0).

### Architect-mandated release gate (ADR-034 revision)

Before the **first live SnapTrade call**, validate that our HMAC-SHA256 base64 signature matches what SnapTrade computes for the same input. The signer self-tests prove our Web Crypto implementation matches Node's `crypto.createHmac` (cross-implementation agreement) but do NOT prove SnapTrade's algorithm matches ours. Run one of:

- `npm run setup` locally (this exercises the signer against `/snapTrade/registerUser` - a 200 response confirms canonicalisation is correct).
- OR feed a known fixture from `src/core/__tests__/snaptradeSign.fixtures.json` to SnapTrade's documented request-signature debug endpoint with a real consumer key, and compare the result.

Until one of those succeeds in production, treat this v0.1 deployment as unverified.

## Local stdio deployment

```bash
cd /path/to/snaptrade-mcp
npm install
npm run build

set -a; source ~/.cloudflare/snaptrade-mcp.env; set +a   # SNAPTRADE_CLIENT_ID + CONSUMER_KEY
node dist/local/index.js setup                            # register + open Connection Portal
```

The Keychain entries land under `com.example.snaptrade-mcp` (service) with accounts `user_id` and `user_secret`. Wire into Claude Code:

```bash
claude mcp add snaptrade \
  --env SNAPTRADE_CLIENT_ID=... \
  --env SNAPTRADE_CONSUMER_KEY=... \
  -- node /path/to/snaptrade-mcp/dist/local/index.js
```

> **Remote-via-OAuth path** for Claude Code is also available once the Worker is deployed:
>
> ```bash
> claude mcp add --transport http snaptrade https://snaptrade-mcp.example.com/mcp
> ```
>
> Claude Code detects the 401 and initiates the OAuth dance on first use. You'll need to append `&admin=<ADMIN_SECRET>` to the `/authorize` URL in your browser when it lands.

## Wiring the Worker into Cowork / claude.ai

In Cowork team settings (or claude.ai -> Settings -> Connectors -> Add custom integration):

- **URL**: `https://snaptrade-mcp.example.com/mcp`
- **Auth**: leave OAuth Client ID / Secret blank - the connector performs Dynamic Client Registration automatically.

On first connect:

1. The client discovers `/.well-known/oauth-authorization-server`.
2. Registers itself via `/oauth/register` (RFC 7591). New `client_id` is recorded in `OAUTH_KV`.
3. Redirects your browser to `/authorize?response_type=code&client_id=...&code_challenge=...&...`.
4. **Your browser lands on the "admin secret required" page.** Manually append `&admin=<ADMIN_SECRET>` to the URL bar and reload (or use the form field on the page).
5. You'll see the consent screen showing the requesting client. Click **Approve**.
6. The Worker calls `completeAuthorization()`, redirects back to the client with an auth code.
7. The client exchanges the code at `/oauth/token` for an access token + refresh token.
8. Client now calls `/mcp` with `Authorization: Bearer <issued_token>`. Library validates it and routes to `mcp/handler.ts`.

After OAuth is wired, run `snaptrade_setup` once from Claude - it returns a Connection Portal URL the operator opens to link a broker. The URL expires in 5 minutes; if it does, just re-run `snaptrade_setup`.

### Retrieving the admin secret

```bash
cat ~/.cloudflare/snaptrade-mcp-admin.txt
```

## Deployment runbook (Worker)

### First-time setup

The `~/.cloudflare/snaptrade-mcp.env` file must already contain:

```
SNAPTRADE_CLIENT_ID=<your_snaptrade_client_id>
SNAPTRADE_CONSUMER_KEY=<your_snaptrade_consumer_key>
```

(`chmod 600`. Never commit.)

```bash
cd worker

# Authenticate wrangler (uses ~/.cloudflare/config.json — same as freeagent-mcp).
export CLOUDFLARE_API_TOKEN=$(jq -r '.api_token' ~/.cloudflare/config.json)
export CLOUDFLARE_ACCOUNT_ID=$(jq -r '.account_id' ~/.cloudflare/config.json)

# KV namespaces — copy the printed IDs into wrangler.toml's REPLACE_AFTER_KV_CREATE_* placeholders.
npx wrangler kv namespace create OAUTH_KV
npx wrangler kv namespace create SNAPTRADE_KV

# Secrets
set -a; source ~/.cloudflare/snaptrade-mcp.env; set +a
printf '%s' "$SNAPTRADE_CLIENT_ID"    | npx wrangler secret put SNAPTRADE_CLIENT_ID
printf '%s' "$SNAPTRADE_CONSUMER_KEY" | npx wrangler secret put SNAPTRADE_CONSUMER_KEY

# Admin secret — create file with umask 077 so it never exists 0644 even briefly.
( umask 077; openssl rand -hex 32 > ~/.cloudflare/snaptrade-mcp-admin.txt )
cat ~/.cloudflare/snaptrade-mcp-admin.txt | tr -d '\n' | npx wrangler secret put ADMIN_SECRET

# Deploy
npx wrangler deploy
```

### Regular updates

```bash
cd worker && npx wrangler deploy
```

### Rotating ADMIN_SECRET

```bash
( umask 077; openssl rand -hex 32 > ~/.cloudflare/snaptrade-mcp-admin.txt )
cat ~/.cloudflare/snaptrade-mcp-admin.txt | tr -d '\n' | npx wrangler secret put ADMIN_SECRET
# No deploy required - secrets are read at request time.
```

Existing issued OAuth tokens remain valid; only the ability to attach NEW OAuth clients changes.

### Revoking ALL issued OAuth clients (panic button)

```bash
npx wrangler kv key list --namespace-id=<OAUTH_KV_ID> | \
  jq -r '.[].name' | \
  xargs -I {} npx wrangler kv key delete --namespace-id=<OAUTH_KV_ID> "{}"
```

All clients will need to re-DCR + re-approve through the admin gate. The SnapTrade user record in `SNAPTRADE_KV` is NOT touched.

### Resetting the SnapTrade user (orphans broker connections - destructive)

```bash
# Wipe the local user record on the Worker side
npx wrangler kv key delete --namespace-id=<SNAPTRADE_KV_ID> 'snaptrade:user'

# AND clear the user on SnapTrade's side (orphans every broker connection):
# Use the local CLI:
node dist/local/index.js reset      # -> calls SnapTrade's deleteUser endpoint
```

After this, the next `snaptrade_setup` call will register a fresh user with a fresh `userSecret`. Every linked broker will need to be linked again.

### What breaks when X is wiped

| Wiped | Symptom | Recovery |
|---|---|---|
| `OAUTH_KV` (library state) | All issued MCP tokens 401; all registered clients gone. Cowork / Claude Code retry with auto-DCR on next call. | Operator re-approves through the admin gate on first reconnect. SnapTrade user record untouched. |
| `SNAPTRADE_KV` (single `snaptrade:user` key) | Worker has issued OAuth tokens but every tool returns `SnapTradeNotRegisteredError`. Issued MCP tokens remain valid. | Run `snaptrade_setup` again - register a fresh user, link broker. **Old broker connections under the old userSecret are orphaned on SnapTrade's side and unreachable.** |
| Both KVs | All clients 401 + no SnapTrade user. | Full re-bootstrap. |

## Known risks tracked

- **HMAC canonicalisation is fragile.** SnapTrade's docs warn that small formatting differences produce different signatures, and `JSON.stringify` does NOT sort keys by default. The signer uses recursive `sortObjectKeys` before stringifying, with self-tests covering nested-object sort order. Run the signer test suite (`npm test`) on every change to anything in `src/core/snaptradeSign.ts` or call-site canonicalisation logic.
- **Portal URL is broker-linking authority.** A leaked Connection Portal URL (5-minute lifetime) would let any recipient link a broker into our SnapTrade user. We never log it; the tool response surfaces it once for the operator to use. Server logs never see it.
- **`SNAPTRADE_CONSUMER_KEY` is P0.** Stored as Wrangler secret only. Rotate immediately via the SnapTrade dashboard if exposure is suspected; deploy with the rotated key; nothing else needs to change because `userSecret` is independent of `consumerKey`.
- **Re-registering `userId` is destructive.** Idempotent `snaptrade_setup` is non-negotiable. Any future refactor must preserve the "check UserStore first" guard.
- **DCR is unauthenticated by spec (RFC 7591).** Registration grants no access - only `/authorize` completion does, and that requires the admin secret. Risk is KV bloat; mitigated by the in-Worker `DCR_RATELIMIT` binding + Cloudflare WAF rate-limit (port the WAF rule from FreeAgent before going live).
- **Single-tenant assumption is encoded by the constant `SNAPTRADE_USER_ID`.** Changing this constant after first registration silently disconnects from the existing SnapTrade user record.

## Known limitations (deferred to v0.2)

- **No `next_cursor` resume token on truncation.** `applyCap` sets `truncated: true` when the 500-row default cap is reached, but provides no way to fetch the next page — callers must narrow the date range manually. Acceptable for the v0.1 use cases (12-month windows, tax-year queries, recent activity) since typical account volumes don't approach 500 rows in those windows. Add a cursor mechanism once a real-world query hits the cap.
- **No SnapTrade activities filtering by `type` server-side.** SnapTrade's per-account `/activities` endpoint either ignores or fuzzy-matches a `type` query param (untested in v0.1). Defensive client-side filter is applied in `src/core/tools/activities.ts`. Faster server-side filtering would reduce payload size for narrow queries (e.g. dividends-only).
- **Cross-currency aggregation requires inline FX.** SnapTrade doesn't return FX rates per dividend; `snaptrade_get_dividends` only computes a `convert_to_gbp_total` when every dividend is already GBP. Adding FX would require a separate rates source (e.g. exchangerate.host).
- **WAF rate-limit rule is shared with `freeagent-mcp`.** Cloudflare Free tier caps rate-limit rules at 1/zone; the existing rule's expression was broadened to `http.host in {"freeagent-mcp.example.com" "snaptrade-mcp.example.com"}` so both servers share the bucket (keyed by IP + colo). Upgrading to Cloudflare Pro would allow per-server buckets.

## Sources

- ADR-034 - port plan from FreeAgent skeleton
- [SnapTrade Request Signatures](https://docs.snaptrade.com/docs/request-signatures)
- [SnapTrade Connection Portal](https://docs.snaptrade.com/docs/implement-connection-portal)
- [SnapTrade Fix Broken Connections](https://docs.snaptrade.com/docs/fix-broken-connections)
- [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider) v0.7.0 - OAuth 2.1 provider
- [MCP authorization spec](https://modelcontextprotocol.io/specification/draft/basic/authorization)
- Sibling MCP: [`../freeagent-mcp/`](https://github.com/davetza/mcp-freeagent) - the proven Worker pattern this server inherits from.
