# Self-hosting Klorn

Klorn is open source under AGPL-3.0. You can self-host the web app and API.
Some features need extra setup or aren't available, and some plan limits apply.
See [Klorn editions](EDITIONS.md).

## Why self-host

- **You control the database.** Mail, classifications and account connections
  are stored in your Postgres. Klorn encrypts saved account credentials with
  your key, but doesn't encrypt stored email content itself. Even with a local
  LLM, cloud AI keys and notifications can send email details to other
  services. See [Local LLM](../README.md#local-llm).
- **Your own Google OAuth client.** When you self-host, **you create your
  own Google OAuth client** — you are the app's owner and (usually) its only
  user, so you need neither Google's verification review nor a CASA
  assessment. (The hosted app's client completed Google's OAuth verification
  review on 2026-10-03.)
- **AGPL keeps it honest.** You are free to run, modify, and redistribute. If
  you run a modified Klorn as a service for others, the AGPL requires
  offering them your modified source.

## Prerequisites

### 1. Your own Google OAuth client (Gmail + Calendar)

1. [Google Cloud Console](https://console.cloud.google.com/) → create (or
   pick) a project.
2. **APIs & Services → Library** → enable **Gmail API** and **Google
   Calendar API**.
3. **OAuth consent screen** → User type **External** → fill the basics →
   under **Test users**, add the Google account(s) you'll log in with.
4. **Scopes:** Add all eight. Signing in requests the first three. Connecting
   Gmail and Google Calendar requests the other five in a separate step. The
   exact lists are in
   [`packages/api/src/mail/gmail.ts`](../packages/api/src/mail/gmail.ts):

   | Scope | Used for |
   | --- | --- |
   | `openid` | Sign-in |
   | `.../auth/userinfo.email` | Account identity |
   | `.../auth/userinfo.profile` | Account display |
   | `.../auth/gmail.readonly` | Reading mail to classify it |
   | `.../auth/gmail.send` | Sending mail, including any automatic replies you turn on |
   | `.../auth/gmail.modify` | Tier labels, read-state, archive, reversible trash |
   | `.../auth/calendar.events` | Reading and changing calendar events |
   | `.../auth/calendar.readonly` | Free/busy conflict detection across all calendars |

5. **Credentials → Create credentials → OAuth client ID → Web
   application.** Authorized redirect URI = your API origin +
   `/api/auth/google/callback` (e.g. `http://localhost:3001/api/auth/google/callback`).
6. Keep the client ID + secret for the env config below.

### 2. An LLM provider (one of three)

- **Anthropic (Claude API)** — `ANTHROPIC_API_KEY` from
  [platform.claude.com](https://platform.claude.com/settings/keys). The
  default provider, and the one klorn.ai runs. Model pins default to
  `claude-haiku-5-5`; a pin that is not a Claude id is served by
  `ANTHROPIC_MODEL` (default `claude-haiku-5-5`).
- **Google Gemini** — `GEMINI_API_KEY` from
  [aistudio.google.com/apikey](https://aistudio.google.com/apikey). Works
  standalone or as a second provider; pins that are not Gemini ids are served
  by `GEMINI_FALLBACK_MODEL` (default `gemini-2.5-flash`).
- **OpenAI-compatible / local** — any OpenAI-compatible endpoint (Ollama,
  LM Studio, vLLM, llama.cpp server): set `OPENAI_COMPAT_BASE_URL` and
  `OPENAI_COMPAT_MODEL`. This alone doesn't keep all email content on your own
  hardware. See [Local LLM](../README.md#local-llm).

With more than one cloud key set, `LLM_PROVIDER_ORDER` (e.g.
`anthropic,gemini`) puts the listed providers first; configured providers it
does not list follow in the default order, so a typo can reorder the chain
but never empty it. A local endpoint keeps its own `OPENAI_COMPAT_PRIORITY`
(first unless set to `last`).

## Path 1 — Deploy to Render (managed, free tier)

The repo's [`render.yaml`](../render.yaml) is a Render Blueprint for the API:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/k08200/klorn)

The blueprint defines the **API service only** — you bring a Postgres and
deploy the web app separately, on any host that runs the Next server build
(`pnpm --filter @klorn/web build`, then `pnpm --filter @klorn/web start`, or
[`Dockerfile.web`](../Dockerfile.web)). Klorn's own production serves a static
export from Cloudflare Pages ([`deploy/cloudflare-pages.md`](deploy/cloudflare-pages.md)),
but that build is pinned to production's API origin: the committed
`public/_headers` CSP names it, so `scripts/check-static-export.mjs` fails a
static build with any other `NEXT_PUBLIC_API_URL`. On Vercel, note that
[`packages/web/vercel.json`](../packages/web/vercel.json) turns Git deployments
off (`git.deploymentEnabled: false`, since Klorn retired its own Vercel
project) — set it back to `true` in your fork.

1. **Create a Postgres first** (Render Postgres free tier, or
   [Neon](https://neon.tech) — for Neon use the PgBouncer options shown in
   [`.env.example`](../.env.example)). Copy its connection string.
2. Click the button. Render prompts for every `sync: false` env var; the
   table below says what to enter. Vars you don't use can be left empty.
3. Deploy the web app with `NEXT_PUBLIC_API_URL` set to the
   Render API URL, then set `WEB_URL` / `CORS_ORIGINS` /
   `GOOGLE_REDIRECT_URI` on the API to match.

Migrations run automatically on boot
([`packages/api/scripts/start.sh`](../packages/api/scripts/start.sh) runs
`prisma migrate deploy` with cold-start retry before starting the server).

### Environment variables (names verified against the API source)

Required — the API won't boot, or won't log in, without these:

| Env var | Purpose | Read in |
| --- | --- | --- |
| `DATABASE_URL` | Postgres connection string | `packages/api/src/db.ts` |
| `JWT_SECRET` | Session JWT signing; boot **fails closed** if unset, or still set to an example value from `.env.example` / `.env.selfhost.example`, outside dev/test. Changing it signs everyone out and affects the rate limit of existing MCP API keys ([limits](mcp/connect-clients.md#limits-and-errors)) | `packages/api/src/auth.ts` |
| `TOKEN_ENCRYPTION_KEY` | AES-256-GCM key (base64, exactly 32 bytes) for OAuth tokens at rest; boot **fails closed** if unset outside dev/test | `packages/api/src/crypto-tokens.ts` |
| `GOOGLE_CLIENT_ID` | Your OAuth client | `packages/api/src/mail/gmail.ts` |
| `GOOGLE_CLIENT_SECRET` | Your OAuth client | `packages/api/src/mail/gmail.ts` |
| `GOOGLE_REDIRECT_URI` | Must exactly match the OAuth client's redirect URI | `packages/api/src/mail/gmail.ts` |
| `WEB_URL` | Where OAuth redirects send the browser back | `packages/api/src/routes/auth.ts` |
| `CORS_ORIGINS` | Allowed browser origins (comma-separated). Production **fails closed** to klorn.ai origins only when unset — your web origin must be listed | `packages/api/src/index.ts` |
| one of `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `OPENAI_COMPAT_BASE_URL` | LLM provider for the classifier | `packages/api/src/providers/index.ts` |
| `NEXT_PUBLIC_API_URL` | *(web app, build-time)* URL browsers use to reach the API | `packages/web` build |

Useful optional vars (full tuning catalog with defaults:
[`packages/api/src/config.ts`](../packages/api/src/config.ts) and
[`.env.example`](../.env.example)):

| Env var | Purpose |
| --- | --- |
| `GMAIL_PUBSUB_TOPIC` | Real-time Gmail push (see below). Unset = polling fallback |
| `GMAIL_PUSH_OIDC_EMAIL` or `GMAIL_PUSH_TOKEN` | Auth for the Pub/Sub push endpoint (OIDC preferred) |
| `GMAIL_PUSH_OIDC_AUDIENCE` | Required with `GMAIL_PUSH_OIDC_EMAIL`: the push subscription's Audience. Without it every push is refused |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_EMAIL` | Web Push notifications |
| `PUSH_QUIET_HOLD_DISABLED` | `true` drops pushes held by quiet hours instead of ringing them once when quiet hours end (default: held and summarized) |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_BOT_USERNAME` / `TELEGRAM_WEBHOOK_SECRET` | PUSH-tier delivery to Telegram |
| `ADMIN_EMAILS` | Comma-separated operator emails with admin access |
| `LLM_PROVIDER_ORDER` | Order of the cloud providers when more than one key is set, e.g. `anthropic,gemini` |
| `JUDGE_MODEL` / `CHAT_MODEL` / `AGENT_MODEL` | Model pins (default `claude-haiku-5-5`) |
| `DAILY_COST_CAP_CENTS` | Per-user daily LLM spend cap (default 100 = $1/day) |
| `KEEPALIVE_URL` | Free-dyno keepalive ping target (Render free tier sleeps) |
| `RATE_LIMIT_ALLOW_IPS` | Rate-limit exemption, unset by default. See [Rate-limit exemption](#rate-limit-exemption-rate_limit_allow_ips) |
| `CLIENT_IP_SOURCE` | Where the client address for rate limits comes from: `socket` (default; `cf-connecting-ip` on Render), `x-forwarded-for` or `cf-connecting-ip`. See [Client address](#client-address) |
| `TRUSTED_PROXY_HOPS` | With `CLIENT_IP_SOURCE=x-forwarded-for`: how many proxies you run in front of the API (default `1`). See [Client address](#client-address) |

#### Rate-limit exemption (`RATE_LIMIT_ALLOW_IPS`)

Read in `packages/api/src/index.ts`, parsed by
`packages/api/src/security/scanner-allowlist.ts`.

- **Format:** comma-separated IPv4 addresses or CIDR ranges, e.g.
  `203.0.113.7,198.51.100.0/24`. A bare address means `/32`.
- **Default:** unset, so no address is exempt.
- **Effect:** requests from a listed address skip the API's per-address HTTP
  rate limits: the global 100 requests per minute and the stricter per-route
  limits (sign-in, registration, password reset and others). Throttles that
  are not per-address HTTP limits still apply, for example the per-account
  lockout after repeated failed sign-ins.
- **Intended use:** a time-boxed, authorized security scan that would
  otherwise be throttled. Unset it when the scan ends.
- **Risk:** every address inside a listed range is exempt. An over-broad range
  turns rate limiting off for all of those addresses, so list the narrowest
  ranges that cover the scanner.
- **Ignored entries:** prefixes wider than `/8`, IPv6 entries and entries
  whose address or prefix does not parse are dropped, never widened. Nothing
  is logged for a dropped entry.
- **Address checked:** the client address chosen by `CLIENT_IP_SOURCE`, the
  same address the rate limiter keys on. By default that is the TCP peer, so a
  header a client sends cannot claim a listed address. The exemption is only
  as reliable as that address: see [Client address](#client-address).
- **Lifecycle:** read once at boot, so a change needs a restart. When at least
  one entry is valid, the API logs
  `[security] rate-limit exemption ACTIVE for N range(s)` at startup.

`docker-compose.selfhost.yml` does not pass it through. To use it, add
`RATE_LIMIT_ALLOW_IPS: ${RATE_LIMIT_ALLOW_IPS:-}` to the api service's
`environment:` block.

## Path 2 — Docker Compose (one box, everything included)

[`docker-compose.selfhost.yml`](../docker-compose.selfhost.yml) runs the full
stack: Postgres 16, the API (Fastify + Prisma), and the web app (Next.js).
The api and web images are prebuilt and published to
[ghcr.io](https://github.com/k08200?tab=packages) — no local toolchain, no
source build.

For a new installation, use the README's
[Docker quick start](../README.md#quick-start-with-docker). It creates random
secrets and makes Klorn available only on this computer. Then add your Google
client and any AI provider to `.env.selfhost`, and run the last command in the
quick start again. It checks the ports before starting Klorn.

Open `http://localhost:3000`. The API is on `:3001`; Postgres stays internal
to the compose network (not published to the host).

`pnpm klorn doctor` (after `pnpm install --filter @klorn/cli`) checks the env
file, Postgres, migrations, the API and the web app in one pass — see
[the `klorn` CLI](self-host-cli.md).

Notes:

- **Schema is automatic.** The API entrypoint runs `prisma migrate deploy`
  (with retry) before serving; `prisma generate` happens at image build.
- **Containers run as a non-root user.** Both images run as `klorn`, uid and
  gid `10001`, not as root. The compose file mounts no volume into `api` or
  `web` (Postgres keeps its own named volume and its own user), so a stock
  setup needs no change. If you add a bind mount, make the host path writable
  by that uid, for example `sudo chown -R 10001:10001 ./klorn-data`. A named
  volume that an older (root) image already wrote to needs the same, for
  example `docker run --rm -v <volume>:/d alpine chown -R 10001:10001 /d`.
  The paths the processes write are:
  - api: `/app/packages/api/data` (file-conversion results; move it with
    `EVE_CONVERSION_STORAGE_DIR`), `/tmp`, and `/home/klorn` (npm cache)
  - web: `/app/packages/web/.next/cache` (Next.js runtime cache), and
    `/home/klorn`
- **Serving beyond localhost?** This is the one case that still needs a
  source build, because `NEXT_PUBLIC_API_URL` is baked into the web bundle.
  See [Reverse proxy](#reverse-proxy) for the four values that change together
  and a working config for Caddy, nginx and Traefik.
- **Local LLM from inside Docker:** `host.docker.internal`, not `localhost` —
  see [Fully local LLM (Ollama)](#fully-local-llm-ollama) for the whole path,
  including the Linux `extra_hosts` line.
- **Healthchecks.** `api` and `web` both have one, and `depends_on` uses
  `condition: service_healthy`, so `up -d` returns once the stack actually
  serves rather than once the containers exist. Check with:
  ```bash
  docker inspect --format='{{.Name}} {{.State.Health.Status}}' \
    $(docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml ps -q)
  ```
  An api stuck at `unhealthy` with the container running is almost always
  Postgres: `/api/health` reports `status: "degraded"` in its body rather than
  failing, and the probe reads that field. `/api/health/ready` answers 503
  while the database is unreachable, for monitors that read status codes.

## Fully local LLM (Ollama)

This section sets up Klorn to use an AI model on your own hardware. To keep
all AI processing there, also make sure that no cloud AI keys are set on the
server or saved in user settings. If you turn on embeddings, run them on your
own hardware too. Notifications can still send email details to other services.
See [Local LLM](../README.md#local-llm).

**Step 2 can also let other devices on your network use Ollama, which has no
sign-in by default.** Use a firewall to block their access to port `11434`, but
allow Klorn's container to connect.

```bash
# 1. Pull the model the API defaults to when OPENAI_COMPAT_MODEL is unset.
ollama pull qwen3:8b

# 2. Ollama has to listen on more than loopback, or the container cannot reach
#    it — `host.docker.internal` arrives from outside the host's 127.0.0.1.
#    Set OLLAMA_HOST=0.0.0.0 (Linux: systemctl edit ollama.service; macOS and
#    Windows: the app's environment) and restart it.
curl -s http://localhost:11434/v1/models | head -c 200
```

Then in `.env.selfhost`:

```dotenv
# host.docker.internal, NOT localhost — inside the container localhost is the
# container. On Linux this hostname needs the extra_hosts line below; on
# Docker Desktop it resolves already.
OPENAI_COMPAT_BASE_URL=http://host.docker.internal:11434/v1
OPENAI_COMPAT_MODEL=qwen3:8b
# Optional. Local servers usually ignore auth and the API already substitutes
# "local" when this is unset. Set it if your endpoint checks it.
OPENAI_COMPAT_API_KEY=

# Leave both empty. If you set a cloud AI key, Klorn can send email content to
# that provider, for example when the local model can't be reached. Some image
# requests use a cloud key first. Users must not save AI keys either.
ANTHROPIC_API_KEY=
GEMINI_API_KEY=
```

On **Linux**, `host.docker.internal` is not automatic. Add it to the API
service in `docker-compose.override.yml`. Compose ignores this file when you
use `-f`, so add `-f docker-compose.override.yml` after
`-f docker-compose.selfhost.yml` in every Compose command. The commands
`klorn up` and `klorn upgrade` don't use override files.

```yaml
services:
  api:
    extra_hosts:
      - "host.docker.internal:host-gateway"
```

### Tools, timeouts, and local embeddings

Set these in `.env.selfhost`, then run `up -d` again. No Compose override is
needed.

- Set `OPENAI_COMPAT_PRIORITY=last` to use the local model only when the cloud
  providers fail. By default it goes first.
- Set `OPENAI_COMPAT_SUPPORTS_TOOLS=true` to opt into tool calls for a model
  and server that support them. Leave it unset for ordinary completions.
- The defaults are 300,000 ms for local LLM requests, 60,000 ms for hosted
  LLM requests, and 30,000 ms for embeddings. `LLM_REQUEST_TIMEOUT_MS`
  overrides all three. The API clamps a valid value to at least 1,000 ms.
  Client retries and provider fallback can extend the total call duration.
- Embeddings are off until `EMBEDDING_MODEL` is set. For Docker with Ollama
  on the host, pull the embedding model and point the embedding client at
  the host explicitly. Its default URL uses the API container's loopback.

  ```bash
  ollama pull nomic-embed-text
  ```

  ```dotenv
  EMBEDDING_MODEL=nomic-embed-text
  EMBEDDING_BASE_URL=http://host.docker.internal:11434/v1
  EMBEDDING_API_KEY=ollama
  ```

  The key defaults to `ollama`. Keeping both the chat and embedding URLs on
  your local server keeps those requests within the self-hosted setup.

Verify the API is actually using it, not silently failing over:

```bash
docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml \
  logs api | grep -i "openai-compat\|provider"
```

A model this size is slower than the hosted default and the classifier is
tuned against larger models — expect lower accuracy, not a different product.
Bigger local models work the same way: pull it, change `OPENAI_COMPAT_MODEL`.

## Reverse proxy

Serving beyond `localhost` means one extra thing beyond TLS: **rebuilding
web.** `NEXT_PUBLIC_API_URL` is inlined into the client bundle at build time,
so the published image only works when browsers reach the API at
`http://localhost:3001`. Four values change together:

```dotenv
WEB_URL=https://klorn.example.com
CORS_ORIGINS=https://klorn.example.com
NEXT_PUBLIC_API_URL=https://klorn.example.com
GOOGLE_REDIRECT_URI=https://klorn.example.com/api/auth/google/callback
```

Then swap the web service's `image:` line for the commented `build:` block and
re-run with `--build`. The api image needs no rebuild — it is configured
entirely at runtime. The Google redirect URI must also be added to your OAuth
client's authorised list, or sign-in fails after consent.

**What to route.** Every HTTP route the API serves is under `/api`, plus a
WebSocket at `/ws`. Everything else is web. So one hostname is enough, and
same-origin means no CORS preflight at all.

### Client address

The API's per-address rate limits, the scan exemption and the address shown
on a signed-in device all use one client address. `CLIENT_IP_SOURCE` says
where it comes from. A forwarding header says whatever the sender wants unless
your own ingress writes it, so the API trusts a header only when you name it:

| `CLIENT_IP_SOURCE` | Address used | Use when |
|---|---|---|
| unset or `socket` | The TCP peer | No proxy: clients connect to the API directly. Behind a proxy this is the proxy, so all clients share one rate-limit bucket |
| `x-forwarded-for` | The `X-Forwarded-For` entry `TRUSTED_PROXY_HOPS` positions from the right (default `1`) | Behind Caddy, nginx or Traefik. Each puts the address it saw last in `X-Forwarded-For`, so with one proxy the rightmost entry is the client and anything to its left came from the client |
| `cf-connecting-ip` | The `CF-Connecting-IP` header | Behind Cloudflare, with the origin reachable only through Cloudflare (a Cloudflare Tunnel, or a firewall that admits only [Cloudflare's ranges](https://www.cloudflare.com/ips/)). Cloudflare sets this header to the connecting client. This is the default on Render, whose edge is Cloudflare |

If the chosen header is missing or malformed, the API falls back to the TCP
peer. An `X-Forwarded-For` entry with a port or brackets (`192.0.2.1:443`,
`[2001:db8::1]`) counts as malformed. An unknown `CLIENT_IP_SOURCE` or an out-of-range `TRUSTED_PROXY_HOPS`
(1–10) stops the API at boot. The API logs the active choice at startup as
`[security] client address source=… trustedProxyHops=…`.

Two rules keep a header-based address dependable:

- **The API is reachable only through your proxy (or Cloudflare).** The stock
  compose file publishes `3001` on every interface. Behind a proxy, publish it
  on loopback instead (`"127.0.0.1:3001:3001"`) or firewall it. A client that
  reaches the API directly can write any `X-Forwarded-For` or
  `CF-Connecting-IP` it likes.
- **Count only proxies you run.** If your proxy sits behind a load balancer
  that also appends to `X-Forwarded-For`, set `TRUSTED_PROXY_HOPS=2`. nginx
  appends whatever arrives; Caddy and Traefik replace the header from a peer
  they do not trust, so list the load balancer in Caddy's `trusted_proxies` or
  Traefik's `forwardedHeaders.trustedIPs` first, or the chain stays one entry
  long and every client shares the load balancer's bucket. With Cloudflare in
  front of your proxy, use `cf-connecting-ip` instead.

Upgrading from a setup that had the proxy set `CF-Connecting-IP` (the earlier
Caddy and nginx examples did): either keep that line and set
`CLIENT_IP_SOURCE=cf-connecting-ip`, or drop it and set
`CLIENT_IP_SOURCE=x-forwarded-for`. Without either, every client shares the
proxy's bucket, which is safe but strict.

One meter counts differently: the key-free playground demo
(`PLAYGROUND_NO_KEY_DEMO_ENABLED`, off by default) spends your own provider
credit, so its 3/minute and 10/day caps count an IPv6 client by the `/64` it
was allocated rather than by its single address — otherwise one allocation's
~1.8e19 addresses each get their own quota and the caps bound nothing. IPv4
clients are still counted per address. Everything else on this page keys on the
one address `CLIENT_IP_SOURCE` chooses.

What the day has spent is kept in the database, next to the daily counts, and
survives a restart; a crash loses at most the last minute. While that total cannot
be read, free sorts are refused. The per-visitor limit
stays in memory only, so that no address is stored.

`PLAYGROUND_FACTS_ENABLED` (off by default) makes that demo sort with the facts
engine and show its reasons instead of four scores. One sort can then make up to
four model calls, so it first reserves 0.68 cents of `DEMO_DAILY_BUDGET_CENTS`
and gives back what the real token counts did not use. A sort with no usable
answer, or with a call whose token count is unknown, keeps the whole 0.68 cents.
From `JUDGE_V3_POLICY_VERSION=v3.3` on, one more call can follow. A visitor who
brings their own key gets the same sort on that key and the model they pick, at
most five calls; a model that gives no readable answer shows no lane.

`PLAYGROUND_SENDER_QUESTION` (off by default) adds one question to such a result
when its lane depends on who sent the mail: does the visitor know the sender,
and is the address real? It makes no model call, and the answer stays in the
visitor's browser; a "Wrong lane?" report only says that the result rested on
one. It does nothing without `PLAYGROUND_FACTS_ENABLED`.

### Caddy

```caddyfile
klorn.example.com {
	@api path /api/* /ws
	# Caddy puts the client last in X-Forwarded-For: set
	# CLIENT_IP_SOURCE=x-forwarded-for on the api service.
	reverse_proxy @api api:3001
	reverse_proxy web:3000
}
```

Automatic HTTPS, and Caddy forwards WebSocket upgrades without extra config.
Run Caddy on the same compose network as the stack, or replace `api:3001` /
`web:3000` with host ports.

### nginx

```nginx
server {
    listen 443 ssl http2;
    server_name klorn.example.com;
    # certbot --nginx writes ssl_certificate / ssl_certificate_key here.

    location /api/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # $proxy_add_x_forwarded_for appends the client address: set
        # CLIENT_IP_SOURCE=x-forwarded-for on the api service.
    }

    # The WebSocket. Without Upgrade/Connection here the app still loads and
    # then silently stops updating in real time — the failure looks like
    # "nothing arrives", not like an error.
    location /ws {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host       $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

TLS: `certbot --nginx -d klorn.example.com` — see
[certbot.eff.org](https://certbot.eff.org/) for the rest.

### Traefik

Assumes a Traefik instance already running with a `websecure` entrypoint and a
Let's Encrypt resolver — this adds labels to the existing services rather than
a Traefik service to our compose. Put it in `docker-compose.override.yml`, and
add `-f docker-compose.override.yml` after `-f docker-compose.selfhost.yml` in
every Compose command:

```yaml
services:
  api:
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.klorn-api.rule=Host(`klorn.example.com`) && (PathPrefix(`/api`) || Path(`/ws`))"
      - "traefik.http.routers.klorn-api.entrypoints=websecure"
      - "traefik.http.routers.klorn-api.tls.certresolver=letsencrypt"
      - "traefik.http.services.klorn-api.loadbalancer.server.port=3001"
  web:
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.klorn-web.rule=Host(`klorn.example.com`)"
      - "traefik.http.routers.klorn-web.entrypoints=websecure"
      - "traefik.http.routers.klorn-web.tls.certresolver=letsencrypt"
      - "traefik.http.services.klorn-web.loadbalancer.server.port=3000"
```

Set `CLIENT_IP_SOURCE=x-forwarded-for` on the api service: Traefik puts the
client last in `X-Forwarded-For`, so each client gets its own rate-limit
bucket. Traefik passes WebSocket upgrades through by default, so `/ws` needs
nothing beyond being matched by the api router above. The api router's rule is more
specific than web's, so Traefik prefers it — no priority needed.

Traefik must share a network with the stack; add its network to both services
in the same override.

## Backup & restore

The [`klorn` CLI](self-host-cli.md) does all of this with checksums and
guard rails: `pnpm klorn backup create`, `pnpm klorn backup list`,
`pnpm klorn backup prune` (retention), and
`pnpm klorn backup restore <file> --target compose` (see its
[restore safety rules](self-host-cli.md#restore-safety-rules)). The manual
commands below are what it automates.

Two things, and the second is the one people lose.

1. **The Postgres volume** — `klorn-selfhost-pgdata`. All mail metadata,
   classifications and learned rules.
2. **`.env.selfhost`** — it holds `TOKEN_ENCRYPTION_KEY`. Stored OAuth tokens
   are AES-256-GCM encrypted with it, so a database restored without the
   original key is a database whose Google connections cannot be decrypted.
   Not recoverable by design. Back it up separately from the dump, and not in
   the same place.

### Dump

```bash
docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml \
  exec -T postgres pg_dump -U klorn -Fc klorn > klorn-$(date +%F).dump
```

`-Fc` is the custom format — compressed, and `pg_restore` can use it. `-T`
matters in cron: without it Docker allocates a TTY and corrupts the stream.

### Restore into a fresh stack

```bash
# 1. Put the ORIGINAL .env.selfhost back first, TOKEN_ENCRYPTION_KEY included.
docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml up -d postgres

# 2. Restore. The api entrypoint runs `prisma migrate deploy` on boot, so let
#    the dump define the schema and start the api afterwards.
docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml \
  exec -T postgres pg_restore -U klorn -d klorn --clean --if-exists < klorn-2026-08-26.dump

# 3. Bring the rest up.
docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml up -d
```

Restoring into a stack whose `TOKEN_ENCRYPTION_KEY` differs from the one the
dump was taken under leaves every Google connection unusable; each account has
to be reconnected. Nothing warns you at restore time — it surfaces later as
sync failures.

Test the restore path once before you need it.

## Real-time Gmail push (optional)

By default the scheduler **polls Gmail about once a minute**
(`SCHEDULER_EMAIL_SYNC_INTERVAL_MS`, `packages/api/src/config.ts`) — that is
the fallback path and it works with zero extra setup. For sub-second
delivery, configure Google Pub/Sub push:

1. In the *same* GCP project as your OAuth client, create a Pub/Sub topic
   and grant `roles/pubsub.publisher` to
   `gmail-api-push@system.gserviceaccount.com`.
2. Create a **push subscription** targeting
   `https://<your-api>/api/gmail/push`, with authentication enabled
   (service-account OIDC) — set `GMAIL_PUSH_OIDC_EMAIL` to that service
   account. Give the subscription an explicit **Audience** (for example the
   push URL itself) and set `GMAIL_PUSH_OIDC_AUDIENCE` to the same value: the
   API refuses every OIDC push while the audience is unset
   (`packages/api/src/routes/gmail-push.ts`). (Fallback: a shared secret via
   `GMAIL_PUSH_TOKEN`, sent as `Authorization: Bearer`.)
3. Set `GMAIL_PUBSUB_TOPIC=projects/<project>/topics/<topic>` on the API.
   Watch registration and renewal are automatic
   (`packages/api/src/mail/gmail.ts`).

If any of this is missing, nothing breaks — Klorn logs that push is not
configured and keeps polling.

## Updating

`pnpm klorn upgrade <version>` (for example `0.4.1`) runs the whole sequence —
pull, back up, migrate with the new image, pin `KLORN_VERSION` in
`.env.selfhost`, restart, and wait for `/api/health` to report the new
version; see [`klorn upgrade`](self-host-cli.md#klorn-up-and-klorn-upgrade).
It doesn't update this repository, use override files or check the ports.

**Klorn's ports may be open to other devices.** This can happen if you didn't
use the README's quick start, or if the port change was undone. An upgrade
doesn't close them. This command shows which addresses can connect:

```bash
docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml ps
```

Run it while Klorn is running. `127.0.0.1:3000` and `127.0.0.1:3001` mean only
this computer. On Linux, this also requires Docker Engine 28 or later. With
older versions, devices on your local network may still connect. `0.0.0.0` or
`[::]` means all network interfaces.

If Klorn should be available only on this computer, use these commands instead
to check the ports before updating. Back up your database first. If you have an
override file, add it to both `docker compose` commands. These checks don't look
at override files, so make sure yours doesn't open more ports.

```bash
git pull &&
  sed -i.bak \
    -e 's|"3000:3000"|"127.0.0.1:3000:3000"|' \
    -e 's|"3001:3001"|"127.0.0.1:3001:3001"|' \
    docker-compose.selfhost.yml &&
  rm docker-compose.selfhost.yml.bak &&
  grep -q '^ *- "127.0.0.1:3000:3000"' docker-compose.selfhost.yml &&
  grep -q '^ *- "127.0.0.1:3001:3001"' docker-compose.selfhost.yml &&
  docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml pull &&
  docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml up -d
```

If `git pull` stops because `docker-compose.selfhost.yml` changed, save any
other edits you made to the file, restore it, then run the commands again. If
you allow connections from other devices on purpose, leave out the `sed`, `rm`
and `grep` lines, and check your firewall and proxy settings yourself.

(If you switched a service to the source-build path, use `up -d --build`
instead of `pull`.)

With `KLORN_VERSION` set in `.env.selfhost`, `pull` fetches that pinned
release; change the pin (or run `klorn upgrade`) to move to another one.

Database migrations apply automatically on the next API boot (additive,
checked into `packages/api/prisma/migrations/`). For the Render path, pushes
to your fork's `main` (or a manual deploy) rebuild the service the same way.
Take a dump before major version jumps — see
[Backup & restore](#backup--restore); [`CHANGELOG.md`](../CHANGELOG.md) flags
anything that needs attention.

## Security model

[`SECURITY.md`](../SECURITY.md) explains how Klorn handles untrusted email,
what it checks before sending, and what those checks don't cover.
