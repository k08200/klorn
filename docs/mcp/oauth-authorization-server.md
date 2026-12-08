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
- ChatGPT custom MCP servers (added under Plugins) and Apps take OAuth, no
  auth, or mixed.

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

8. **Tokens are opaque and hashed**, like API keys, and minted the same way
   (`mcp/credential-mark.ts`): 40 random hex characters, then a 24-character
   server mark. The mark tells the rate limit that this server minted the
   string. It never authenticates. Access token `klorn_oat_<64 hex>`, one
   hour. Refresh token `klorn_ort_<64 hex>`, 30 days, rotated on every use (the
   spec requires rotation for public clients). Reuse of a rotated refresh token more than 30 seconds after its
   rotation revokes the whole grant; within 30 seconds it gets `invalid_grant`
   and nothing else, so two racing refreshes do not kill a connector.
   Authorisation codes live two minutes and are single use; a replayed code
   revokes the grant it created. The grant is the unit of revocation: tokens
   have no revoked state of their own and are good only while their grant is.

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
| `GET /api/mcp-oauth/grants/:id/activity` (also dark while write tools are off) | session | 5 |

While live, a 401 from `POST /api/mcp` carries
`WWW-Authenticate: Bearer resource_metadata="<issuer>/.well-known/oauth-protected-resource/api/mcp"`
(plus `error="invalid_token"` when a bearer token was presented). The body does
not change. No `scope` parameter, so clients request the PRM
`scopes_supported`. A lapsed subscription is a 403 with no challenge: signing in
again would not help.

### Access tokens at `POST /api/mcp`

- Each call checks that the token is an unexpired access token, its grant is not
  revoked, the client is still on the allowlist, and the grant's resource is the
  one this server serves now. The entitlement check follows, as for API keys.
- An API key and an access token are told apart by shape, so a request makes one
  credential lookup at most; a refresh token makes none. The token and its grant
  are read in one query: reading one and then the other fails with an error if
  the grant is deleted between the two.
- Rate limits (API keys included), each in memory:
  - Before authentication, a credential with a server mark has its own 60 a
    minute, even on a first use after a restart. So nothing other callers send
    from the same address can use it up. A mark only says that this server
    minted the credential: an expired or revoked one keeps its bucket, and its
    lookups count against it.
  - Tokens without a mark (made up, or minted before marks or under an earlier
    `JWT_SECRET`), refresh tokens and, while dark, access tokens share 60 a
    minute per client address.
  - Requests without a token share a separate 300 a minute per address. A
    client's first request has no token, and an app's users share its servers'
    addresses. An IPv6 client counts by its /64.
  - After authentication, 60 a minute per API key or connected app, across the
    app's tokens, so a refresh does not start a new allowance.
- `lastUsedAt` is updated about every five minutes, without the request waiting
  for it.
- While dark, a token is treated as any junk bearer: no lookup, no challenge,
  and the bucket of the caller's address.

### Token and revocation requests

- Form bodies only, 16 KiB at most. A repeated parameter is `invalid_request`,
  an empty one counts as absent (RFC 6749 §3.2). The form parser is scoped to
  these two routes: the consent decision stays JSON-only, which a cross-site
  HTML form cannot send.
- `client_secret`, `client_assertion` and HTTP Basic are refused with
  `invalid_client`, as is a `client_id` off the allowlist (so removing a client
  also stops its refreshes). None of these checks touches the code or token.
- `redirect_uri` and `resource` are optional and must match when present (OAuth
  2.1 drops the first; PKCE and the stored grant bind both anyway). The stored
  resource must also be the one this server serves now.
- A refresh's `scope` is ignored, and the response always states the real
  scope. Refusing it would break a client that repeats the scope it first asked
  for after the user allowed less.
- No refresh token without `offline_access`.
- Revocation needs only the token. Either kind ends the whole grant (RFC 7009
  §2.1 allows it for an access token); an expired one ends nothing. The answer
  is always an empty 200.
- Limits while live: 60 token and 30 revocation requests a minute per address.
  An app's users share its servers' addresses, and each refreshes about once an
  hour.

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
- **Entitlement (PRs 3 and 4, done).** Approval needs entitlement; the token
  endpoint checks it again at redemption and refresh (a refused refresh does
  not spend the token), and `/api/mcp` on every call, so a lapsed subscription
  stops a connected client. The token endpoint's check
  (`mcp-oauth/entitlement.ts`) is the rule `/api/mcp` applies to API keys, Klorn
  Teams seats included.
- **One instance.** Pending requests and codes live in process memory, like
  login handoff codes. A second API instance would need them in the
  database first.
- **Code replay (PR 3, done).** Codes are in memory, so redeeming one is a
  synchronous step with no race. A wrong verifier, client, redirect URI or
  resource burns the code. Each code is issued with the id of the one grant it
  may create, so a replay revokes exactly that grant, not the user's other
  connections. A replay that lands while the first redemption is still writing
  its grant finds nothing to revoke, so it leaves a mark; the first redemption
  checks for it after its write and revokes the grant itself. The mark lasts two
  minutes from the redemption, longer than that write can take.
- **Refresh rotation (PR 3, done).** One conditional update
  (`WHERE rotatedAt IS NULL`) gives racing refreshes exactly one winner, and a
  second (`WHERE revokedAt IS NULL` on the grant) takes the grant's row lock, so
  a refresh and a revocation cannot pass each other. Both share a transaction
  with the new pair: if storing it fails, the old token is not spent. That
  transaction locks the account row first, in the order the data wipe and
  account deletion take it, so it cannot deadlock with either. The grace rule in
  decision 8 applies to the loser. Reuse is checked before expiry, because a
  thief's rotated chain outlives the stolen token; a spent token that has
  expired is still recognised until the grant's next refresh drops it. Revisit
  if real clients drop the connector on that `invalid_grant`.
- **Replay reports (PR 3, done).** A replayed code or refresh token that ends a
  grant is logged and sent to Sentry once, with the grant id only.
- **Token leakage (PRs 3 and 4, done).** Pino redaction for the token request
  fields and the `authorization` and `cookie` headers (`LOG_REDACTION`; nothing
  logs a body or headers today, so it is a backstop). The shared redactor knows
  `klorn_oat_`, `klorn_ort_` and `klorn_sk_`, which covers Sentry text; Sentry
  already drops string bodies. Request and 404 logs keep the path only.
  Token and revocation answers are `no-store`, as every API response is.
  Nothing on the `/api/mcp` path logs a presented token or its digest, not even
  when a failed lookup's error quotes it (tested with the API's logger settings
  at trace level, the console and Sentry).
- **Purge (PRs 3 and 4, done).** The data wipe deletes grants and tokens in
  its first step, which cuts off access. `McpOAuthGrant` is data-wipe fenced: the
  client's server, not the user, redeems the code, so a code approved just
  before a wipe could otherwise reconnect the app after it. The fence (five
  minutes after the purge) outlasts a code (two), and a fenced redemption
  answers `invalid_grant`. A pending request needs no purge. The wipe deletes
  the user's device rows, which ends every session, so approving one afterwards
  takes a new sign-in, a new decision. One approved while the wipe is still
  running yields a code the fence outlasts. It expires in ten minutes either
  way. A wiped user's access token gets a 401 at `/api/mcp`
  (`mcp-oauth-access-pg.test.ts`).
- **Grant notification (PR 5, done).** When an app is connected, the user gets a
  notice in the bell, in open clients and on their devices (quiet hours apply),
  with a link to the connected-apps list (`notify/app-connected-notice.ts`). It
  is sent once, after the replay check, and never on a refresh. The app's tokens
  do not wait for it. Storing it is retried after 1 second and again 30 seconds
  later, and a notice that is still not stored is reported to Sentry. With that
  list it is the backstop for the remaining phishing case above.
- **Connected apps (PR 5, done).** These routes need a session but no active
  plan, so a lapsed user can still disconnect an app. Every query is limited to
  the signed-in user: `revokeGrant`, which the token endpoints use, does not
  check who asks. The list has every connection that can still be used (not
  revoked, with an access token or an unspent refresh token that has not
  expired), so connecting an app twice lists it twice. Disconnecting always gets
  the same answer. Activity answers 404 with a `code` for any id that is not the
  user's. The web hides the section only on a dark route's own 404. Any other
  failure is shown as an error, never as an empty list.
- **Principal id (PR 4, done).** `McpWriteAudit.apiKeyId` and
  `agentTierKeyId` hold `oauth:<grantId>` for a connected app. Every reader was
  checked: none joins to `ApiKey` or parses the id. The lane undo stores and
  restores it as is; the wipe goes by user and log retention by date; the
  refused-write throttle uses it as an opaque key. The API-key activity page
  looks the key up in `ApiKey` first, and its id pattern excludes `:`, so a
  connected app's writes are not shown there but under Connected apps (PR 5). The write cap is
  per user, so a key and an app share it.
- **Revocation (PR 3, done).** RFC 7009: an empty 200 for any token, never
  revealing whether one existed; rate limited.
- **Allowlist at use (PR 4, done).** `/api/mcp` refuses a token whose grant's
  client is no longer on the allowlist, as the token endpoint does.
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

In the database (PR 3, migration `20261201020000_mcp_oauth_grants`), both with
`userId` and the two standard RLS policies:

- `McpOAuthGrant`: created at the first token exchange, not at approval, so
  an abandoned flow leaves no row; its id is the one its code was issued with.
  `userId`, `clientId`, client label, `permission`, `resource`, `consentedAt`,
  `consentVersion`, `lastUsedAt`, `revokedAt`. Data-wipe fenced, and deleted by
  the wipe (see Purge above).
- `McpOAuthToken`: `tokenHash` (unique), `kind` (access or refresh), `grantId`,
  `userId`, `expiresAt`, `rotatedAt`. Deleted with its grant. Not fenced: an
  insert needs the grant row. A spent refresh token stays until it expires, for
  reuse detection. Each refresh deletes its grant's expired rows; log retention
  clears what an idle grant leaves, 30 days after expiry (so up to 60 days after
  its last refresh). An app that refreshes
  every hour around the clock holds about 720 rows, roughly 0.4 MB with indexes
  (an estimate). Keeping spent tokens for less time would miss a reuse by a
  client that was idle for longer.

## Pull requests

1. Design doc, flag and issuer config, client allowlist and metadata
   resolver, the three metadata routes.
2. a. `GET /authorize`, the consent API, in-memory requests and codes, the
   binding cookie (no schema change). b. The web consent page and its
   en/ko/zh strings, including the Limited Use disclosure.
3. Grant and token tables, token and revoke endpoints, rotation, replay
   handling, expiry sweep, data wipe, log and Sentry redaction.
4. `POST /api/mcp` accepts access tokens; `WWW-Authenticate`; rate-limit key
   for tokens; entitlement and allowlist checks on every call.
5. Settings → Integrations → Connected apps (list, disconnect, what the app
   changed), the notification when an app is connected, en/ko/zh strings, client
   docs (Claude and ChatGPT), the "Not supported yet" section, and
   `readOnlyHint` on the MCP tools that change nothing (ChatGPT treats a tool
   without it as a write).

## Before the flip

- All five PRs merged and deployed; `MCP_OAUTH_ISSUER=https://api.klorn.ai`
  and `WEB_URL` pointing at the web app in Render.
- Web: `NEXT_PUBLIC_MCP_OAUTH_API_URL=https://api.klorn.ai` in the Cloudflare
  Pages build, landing together with the `public/_headers` CSP that includes
  it (`check-static-export.mjs` fails a build where the two disagree), and the
  CSP regex in `scripts/cloudflare-pages.test.mjs` updated in the same change.
- Security review of the whole flow (code replay, refresh reuse, open
  redirect, consent CSRF, token leakage in logs and Sentry). Done on
  2026-12-05, by reading the code: nothing critical or high. Two things to
  watch in the end-to-end run: a client that gives up on a refresh and retries
  it more than 30 s later loses the connection (reuse detection, decision 8),
  and token and revoke requests are limited per caller address, which the
  clients' servers may share.
- End to end with a real claude.ai account and a ChatGPT plan that can add a
  custom MCP server (Business, Enterprise or Edu; OpenAI says Pro is read-only).
  Follow the steps in `connect-clients.md` exactly, the notice and the
  connected-apps list included. Known risk: on 2026-04-16 OpenAI support said
  ChatGPT was not detecting CIMD correctly; unconfirmed whether that is fixed.
- Confirm that the API host the web app calls and `api.klorn.ai` are the same
  service, since the connected-apps list uses the first. Confirmed on
  2026-12-05: requests to the two hosts, interleaved, reported the same commit
  and one rising uptime.
- `docs/mcp/connect-clients.md`, `README.md`, `docs/comparisons.md` and
  `website/llms.txt`: say that hosted Klorn offers this.
- Decided by the founder on 2026-12-08, all three as they work today:
  - The device push for a newly connected app respects quiet hours. Inside
    them the push is dropped, not delayed, and only the bell and open clients
    show the notice.
  - Turning the flag off stops every token and hides the list. A connection
    that has not expired works again if the flag is turned back on.
  - A connection has no maximum age. It lasts as long as the app keeps
    refreshing at least every 30 days, unless it is revoked or the
    subscription lapses.
- Founder: privacy policy wording for mail data reaching a client the user
  connected, from the Google Limited Use angle as well.

## Sources (checked 2026-11-29; the OpenAI and Claude pages again 2026-12-01)

- https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization
- https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration
- https://claude.com/docs/connectors/building/authentication
- https://developers.openai.com/apps-sdk/build/auth
- https://developers.openai.com/api/docs/guides/developer-mode (now "Add custom
  MCP server")
- https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt-beta
- https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
