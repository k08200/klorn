# MCP OAuth 2.1 authorisation server (step A7)

Status: in progress. L25 ("OAuth 2.1 authorisation server: deferred past v1")
was lifted by the founder on 2026-11-29. Flag `MCP_OAUTH_ENABLED`, OFF by
default. While it is off, every route below answers the same 404 as an
unregistered route, and `POST /api/mcp` behaves exactly as it does today.

## Why

`POST /api/mcp` accepts a static `klorn_sk_` API key. That covers CLI clients
(Claude Code, Codex, Cursor, Gemini CLI, the xAI API). Hosted clients cannot
send a static header:

- claude.ai custom connectors (web, Desktop, mobile) take a server URL and run
  OAuth. Their dialog offers CIMD, DCR or a client ID typed by the user.
- ChatGPT developer mode and Apps take OAuth, no auth, or mixed.

Both follow the MCP authorisation spec (revision 2026-07-28, unchanged from
2025-11-25 for what we use). One authorisation server opens both.

## Decisions

1. **Client registration: CIMD only, against a closed allowlist.** No DCR.
   DCR is deprecated in the 2026-07-28 revision, mints a client row on every
   fresh connection, and lets any party put its own name on our consent
   screen. The allowlist names exact `client_id` URLs:

   | Client | `client_id` | Redirect host |
   |---|---|---|
   | Claude (web, Desktop, mobile) | `https://claude.ai/oauth/mcp-oauth-client-metadata` | `claude.ai` |
   | ChatGPT | `https://chatgpt.com/oauth/client.json` | `chatgpt.com` |

   ChatGPT uses that fixed `client_id` only when the server returns `iss` on
   every authorisation response; we do (decision 4). Claude Code
   (`https://claude.ai/oauth/claude-code-client-metadata`, loopback
   redirects) is not in v1: it already connects with an API key.

2. **Public clients only.** `token_endpoint_auth_methods_supported: ["none"]`.
   Claude picks CIMD only when `none` is listed. ChatGPT's document offers
   `none` and `private_key_jwt` and uses the intersection with ours. A token
   request that carries `client_secret` or `client_assertion` is refused.

3. **PKCE S256 only.** `code_challenge_methods_supported: ["S256"]`. Clients
   refuse a server that omits it.

4. **RFC 9207 `iss` on every authorisation response**, success and error,
   equal to `issuer` byte for byte, and
   `authorization_response_iss_parameter_supported: true`.

5. **Issuer and resource.** `MCP_OAUTH_ISSUER` (production
   `https://api.klorn.ai`): https, origin only, no trailing slash, no path.
   The resource is `<issuer>/api/mcp`, no trailing slash. The same issuer
   string goes into AS metadata, PRM `authorization_servers` and `iss`.
   Clients compare these strings exactly. A missing or malformed issuer keeps
   every route dark even with the flag on.

6. **Scopes map onto the existing key permission.** `mcp:read` always;
   `mcp:write` is advertised only while `MCP_WRITE_TOOLS_ENABLED` is on.
   `offline_access` is listed in AS metadata only (refresh tokens; ChatGPT
   loses access without it). A grant stores `permission` (`read` or
   `read_write`) exactly like `ApiKey`, and the MCP endpoint folds it at use
   time the same way: `read_write` acts only while the write flag is on.

7. **Consent lives on the web app, not the API host.** The web session is a
   JWT in localStorage, never a cookie, so `GET /authorize` on `api.klorn.ai`
   cannot see who is signed in. It validates the request, parks it in memory
   for 10 minutes (like `auth/pending-links.ts`: one API instance, a restart
   means "start again"), sets a browser binding cookie, and redirects to
   `<WEB_URL>/oauth/consent#request=<handle>` (fragment: never sent to the
   web host or in a Referer). That page signs the user in if
   needed (`/login?next=`), shows the client and the redirect host from our
   allowlist (never the self-asserted `client_name`), and posts the decision
   to the API with the session JWT. The API answers with the redirect URL,
   and the page navigates to it.

8. **Tokens are opaque and hashed**, like API keys. Access token
   `klorn_oat_<64 hex>`, one hour. Refresh token `klorn_ort_<64 hex>`,
   30 days, rotated on every use (the spec requires rotation for public
   clients). Reuse of a rotated refresh token more than 30 seconds after its
   rotation revokes the whole grant; within 30 seconds it gets `invalid_grant`
   and nothing else, so two racing refreshes do not kill a connector.
   Authorisation codes live two minutes and are single use; a replayed code
   revokes its grant.

9. **An OAuth token is an MCP principal, never a session.** `requireAuth`
   never accepts it. At `POST /api/mcp` it resolves to
   `{userId, permission, keyId: "oauth:<grantId>"}`, so the tool gate, write
   audit, `set_tier` stamps and rate limits work unchanged. The paywall check
   is the same as for keys.

## Endpoints

All on the API host. Every one is dark while the flag is off or the issuer is
invalid.

| Route | Auth | PR |
|---|---|---|
| `GET /.well-known/oauth-authorization-server` | public | 1 |
| `GET /.well-known/oauth-protected-resource` | public | 1 |
| `GET /.well-known/oauth-protected-resource/api/mcp` | public | 1 |
| `GET /api/mcp-oauth/authorize` | public (validates client) | 2a |
| `GET /api/mcp-oauth/requests/:handle` | session + binding cookie + entitlement | 2a |
| `POST /api/mcp-oauth/requests/:handle/decision` | session + binding cookie + entitlement | 2a |
| `<WEB_URL>/oauth/consent` (web page) | session | 2b |
| `POST /api/mcp-oauth/token` (form-encoded) | PKCE / refresh token | 3 |
| `POST /api/mcp-oauth/revoke` (RFC 7009) | the token itself | 3 |
| `POST /api/mcp` (accepts `klorn_oat_`) | access token | 4 |
| `GET /api/mcp-oauth/grants`, `DELETE /api/mcp-oauth/grants/:id` | session | 5 |

With the flag on, a 401 from `POST /api/mcp` carries
`WWW-Authenticate: Bearer resource_metadata="<issuer>/.well-known/oauth-protected-resource/api/mcp"`
(plus `error="invalid_token"` when a token was presented). The body does not
change. No `scope` parameter, so clients request the PRM `scopes_supported`.

## Client metadata fetch

Allowlisted URLs only, so the fetch never reaches a host we did not name. It
still goes through `ssrfSafeHttpsAgent`, follows no redirects, needs a 200,
reads at most 16 KiB within 5 seconds, and parses JSON. The document must
carry `client_id` equal to the URL, a `client_name`, and `redirect_uris`;
`none` must be among its token endpoint auth methods. A redirect URI is kept
only if it is https on the allowlisted host and already in canonical form
(the parsed `href` equals the raw string), so later exact matching and the
`Location` header see one unambiguous string. Results are cached for the
response's `max-age`, at most five minutes (both clients serve 300 seconds).
Failures are not cached.

## Security requirements for PRs 2–5

From the security review of PR 1 (2026-11-29). Each is a merge blocker for
the PR named.

- **Consent phishing (PR 2a binding and claim, done; PR 2b screen).** The pending request, not the user, is the
  untrusted party: an attacker can start a flow in their own Claude or
  ChatGPT account and send the victim the consent link.
  - `GET /authorize` sets a same-site, `HttpOnly`, `Secure` binding cookie on
    the API host; the decision call from the web app sends it
    (`credentials: "include"`; `app.klorn.ai` and `api.klorn.ai` are same
    site). A consent link opened in another browser is refused with "start
    again from Claude/ChatGPT".
  - Request ids are 32 random bytes, single use, and claimed by the first
    signed-in user who opens them.
  - The screen shows the signed-in account's address, the client label and
    redirect host from the allowlist, the permission asked for, and a plain
    warning to continue only if the user started this from that app.
  - What remains (an attacker sending the authorize URL itself) depends on the
    client binding `state` to its own session, as in any OAuth server. The
    grant notification and the connected-apps list are the backstop.
- **Inputs fixed at authorize time (PR 2).** `redirect_uri`, `state`, the
  PKCE challenge, `resource` and scope are stored when the request is created
  and never accepted again at decision time. `redirect_uri` must equal one of
  the stored canonical URIs exactly. An unknown client or a bad
  `redirect_uri` renders an error and never redirects. `resource` must equal
  the one resource value. `/login?next=` keeps using `safeRelativePath`.
- **Unauthenticated writes (PR 2a, done).** `GET /authorize` allows 10
  requests a minute per address and parks at most 5 live requests per address
  (IPv6 by /64, `clientAddressBucket`) out of 1000 in all; a sweep drops
  expired ones. While dark the route keeps the global limit, so a burst sees
  the same 404s as an unknown route. A client document that failed to fetch
  or validate is remembered for 30 seconds, so a flood cannot turn into
  outbound fetches. The binding cookie is `__Host-` (Path=/, no Domain), so a
  sibling host under klorn.ai cannot plant one.
- **Consent page (PR 2b).** Calls the issuer host (`api.klorn.ai`), not
  `NEXT_PUBLIC_API_URL`: production's API base is `klorn-api.onrender.com`,
  another site, where the binding cookie would never be sent. The host comes
  from a build switch (`NEXT_PUBLIC_MCP_OAUTH_API_URL`), never from the URL
  (a forged link would receive the session token); the switch adds exactly
  that origin to `connect-src`, and unset the CSP stays byte for byte
  (`scripts/check-csp.mjs`, Picker precedent). Calls with `credentials: "include"`
  and `redirect: "error"`; the handle rides in the fragment, so the global
  `strict-origin-when-cross-origin` referrer policy never carries it, and the
  global `frame-ancestors 'none'` covers clickjacking; navigates with
  `location.replace` so the handle leaves history; explains `WRONG_BROWSER`
  as "start again from Claude/ChatGPT"; a browser smoke test of the cookie
  across a real cross-site redirect, Safari included (local dev needs https
  or a Chromium browser: `__Host-` requires Secure).
- **Entitlement (PR 3, 4).** Approval needs entitlement today; the token
  endpoint checks it again at redemption and refresh, and `/api/mcp` on
  every call, so a lapsed subscription stops a connected client.
- **One instance.** Pending requests and codes live in process memory, like
  login handoff codes. A second API instance would need them in the
  database first.
- **Code replay (PR 3).** Consume with a conditional update
  (`WHERE consumedAt IS NULL`); a wrong verifier burns the code; a replay
  revokes the grant and every token minted from it.
- **Refresh rotation (PR 3).** Rotate with one conditional update
  (`WHERE rotatedAt IS NULL`) so two racing refreshes have exactly one winner
  and the grant never forks. The grace rule in decision 8 applies to the
  loser. Revisit if real clients drop the connector on that `invalid_grant`.
- **Token leakage (PR 3 and 4).** Pino redaction for `authorization` and the
  token request body fields (`code`, `code_verifier`, `refresh_token`);
  confirm query strings stay out of the 404 and error logs; a Sentry scrub for
  `klorn_oat_` and `klorn_ort_`; `no-store` on token responses (the global
  hook already sets it); the consent page sent with `frame-ancestors 'none'`.
- **Purge (PR 4).** `purgeUserData` revokes grants and tokens and deletes the
  user's pending requests. A test proves a purged user's access token gets a
  401 at `/api/mcp`.
- **Principal id (PR 4).** Before reusing `apiKeyId` for `oauth:<grantId>`,
  check every reader of `McpWriteAudit.apiKeyId` and `agentTierKeyId` for a
  join to `ApiKey`.
- **Revocation (PR 3).** RFC 7009: 200 for unknown tokens, never revealing
  whether one existed; rate limited.
- **Google Limited Use (PR 2, before the flip).** Connecting a client sends
  Gmail-derived data to Anthropic or OpenAI. The consent screen says so in
  plain words, the grant records when the user agreed and to which wording,
  and the privacy policy names this flow. Founder check on the verification
  impact before the flip.

## Data

In memory (PR 2a), keyed by SHA-256 of the value handed out and bounded at
1000 entries each; a full store refuses rather than evicting a live flow:

- Pending authorisation requests (`mcp-oauth/pending-authorizations.ts`),
  10 minutes: the validated request, the binding cookie's digest, and the
  user who claimed it.
- Authorisation codes (`mcp-oauth/authorization-codes.ts`), 2 minutes,
  single use; a redeemed code stays as a tombstone until it would have
  expired, so a replay is recognised. Each carries `consentedAt` and
  `consentVersion` for the grant.

In the database (PR 3):

- `McpOAuthGrant`: created at the first token exchange, not at approval, so
  an abandoned flow leaves no row. `userId`, `clientId`, client label,
  `permission`, `resource`, `consentedAt`, `consentVersion`, `lastUsedAt`,
  `revokedAt`. Tenant RLS. In `UNFENCED_MODELS` (an account action, like
  `ApiKey`). `purgeUserData` revokes it.
- `McpOAuthToken`: `tokenHash` (unique), `kind` (access or refresh),
  `grantId`, `expiresAt`, `rotatedAt`, `revokedAt`. Parent-scoped through the
  grant. A sweep deletes expired rows.

## Pull requests

1. Design doc, flag and issuer config, client allowlist and metadata
   resolver, the three metadata routes.
2. a. `GET /authorize`, the consent API, in-memory requests and codes, the
   binding cookie (no schema change). b. The web consent page and its
   en/ko/zh strings, including the Limited Use disclosure.
3. Token and revoke endpoints, rotation, replay handling, expiry sweep.
4. `POST /api/mcp` accepts access tokens; `WWW-Authenticate`; rate-limit key
   for tokens; `purgeUserData`.
5. Settings → Connected apps (list, revoke), en/ko/zh strings, client docs
   (claude.ai and ChatGPT), and the "Not supported yet" section.

## Before the flip

- All five PRs merged and deployed; `MCP_OAUTH_ISSUER=https://api.klorn.ai`
  and `WEB_URL` pointing at the web app in Render.
- Web: `NEXT_PUBLIC_MCP_OAUTH_API_URL=https://api.klorn.ai` in the Cloudflare
  Pages build, landing together with the `public/_headers` CSP that includes
  it (`check-static-export.mjs` fails a build where the two disagree), and the
  CSP regex in `scripts/cloudflare-pages.test.mjs` updated in the same change.
- Security review of the whole flow (code replay, refresh reuse, open
  redirect, consent CSRF, token leakage in logs and Sentry).
- End to end with a real claude.ai account and a ChatGPT plan that has
  developer mode. Known risk: on 2026-04-16 OpenAI support said ChatGPT was
  not detecting CIMD correctly; unconfirmed whether that is fixed.
- Founder: privacy policy wording for mail data reaching a client the user
  connected, from the Google Limited Use angle as well.

## Sources (checked 2026-11-29)

- https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization
- https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration
- https://claude.com/docs/connectors/building/authentication
- https://developers.openai.com/apps-sdk/build/auth
- https://developers.openai.com/api/docs/guides/developer-mode
