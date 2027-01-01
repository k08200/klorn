# Klorn

> **See which customers are waiting on you today, and know when their quote has actually gone out.**

[![CI](https://github.com/k08200/klorn/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/k08200/klorn/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-v0.4.0-blue.svg)](CHANGELOG.md)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#contributing)

Klorn is an open-source email app for small teams that run on Gmail, especially people who send quotes to customers. When a customer asks for a reply or a quote by a date, Klorn shows it in **Today** with the sentence that set the deadline. A quote request stays listed after a simple acknowledgment such as "got it, we'll send it soon". It's removed once Klorn sees the actual quote reply in the same Gmail thread. Other reply requests follow different rules, described in [What counts as answered](#what-counts-as-answered).

**[Start free at klorn.ai](https://klorn.ai)**

[![Klorn's Today screen on Mac: mail by lane across accounts, with the day's calendar beside it (demo data)](website/media/app-2026-10/today-light-1200.webp)](https://klorn.ai)

<sub>Demo data. This screenshot is from October 2026, before the customer deadline list was added.</sub>

## Customer deadlines in Today

**Who it's for:** people who answer customer requests from Gmail and need to know which quotes or replies are due.

1. **A customer asks for something by a date.** For example: *"Could you send your quote for the storefront signs by 5pm today PT?"*
2. **Today lists it.** Under **Customers to reply to today**, each row shows the sender, the subject, the sentence with the deadline, whether the request is due today or overdue, and which connected Gmail mailbox it arrived in. Opening a row takes you to the email, ready for a reply.
3. **You reply in the same Gmail thread.** You can send from Klorn or from Gmail.
4. **Klorn checks Gmail.** The next time Today loads, Klorn checks the thread in Gmail. For a quote request, a simple acknowledgment keeps the item listed. Once Klorn sees your actual quote reply, it records it and stops listing that request.

Quote tracking is described in [#1931](https://github.com/k08200/klorn/pull/1931). On hosted Klorn, the whole flow was tested once from start to finish in [#1938](https://github.com/k08200/klorn/pull/1938): a quote request appeared, and the actual quote reply in the same Gmail thread removed it.

### What counts as answered

**Quote requests.** A simple acknowledgment, such as "thanks, we'll get back to you", doesn't clear a quote request, whether you write it or Klorn sends it automatically. The request stays in Today until Klorn sees the actual quote reply in the same Gmail thread. To decide whether a reply is the quote, Klorn looks only at replies that pass the checks below, and reads a limited amount of their text.

**Other reply requests.** Generic reply tracking works differently. A request that isn't for a quote clears when Gmail shows a reply from you that meets the checks below. Klorn doesn't check what that reply says. For these requests, Klorn reads only the headers of the Gmail thread, not message bodies, snippets or attachments.

In both cases, a message counts as your reply only if all of these are true:

- Gmail labels it as sent, and it isn't a draft.
- It was sent after the customer's email.
- Its `In-Reply-To` or `References` header names the customer's email.
- It's addressed (To, Cc or Bcc) to the customer or to their `Reply-To` address.
- It isn't marked `Auto-Submitted`. Klorn's own automatic replies carry this header, so a "thanks, we'll get back to you" sent automatically by Klorn doesn't clear the request.


### Limits

- **Naver, iCloud and other IMAP mailboxes are listed, but can't be checked the same way.** The thread check above runs only on Gmail. IMAP mail has no thread, so each email is its own request. A general request clears when you answer it through Klorn. A quote request stays after a reply, marked as not verified. Klorn can't see a reply written in another app, so you can mark these requests as done yourself, and undo it ([#2081](https://github.com/k08200/klorn/pull/2081)). The Mac app lists them but has no button for it yet.
- **Not every request is detected.** For a general reply request, the email must come from a sender or domain you've labeled as a customer, or Klorn must have categorized it as customer mail. Some plainly worded quote requests can be listed without a customer label ([#1934](https://github.com/k08200/klorn/pull/1934), [#1939](https://github.com/k08200/klorn/pull/1939)), such as *"Could you send your quote for the storefront signs by 5pm today PT?"* On 2026-12-12, hosted Klorn listed synthetic demo requests like this with 5pm PT, CT and MT deadlines ([#1939](https://github.com/k08200/klorn/pull/1939)). [#1934](https://github.com/k08200/klorn/pull/1934) also handles ET. Many other wordings of a quote request are still missed, so keep checking your inbox. Mailing-list and automated mail is skipped. The request must use a recognized English or Korean phrase, such as "please reply", "can you send a quote" or "회신 부탁". A request that isn't for a quote also needs a deadline written as "by …", "before …", "no later than …" or "…까지". If it gives conflicting deadlines, or a time Klorn can't read, it's left out. A quote request without a readable deadline is still listed, for you to review. Text quoted from earlier messages is ignored.
- **Dated requests appear on the day they're due.** Requests due later aren't shown before that day.
- **If Gmail can't be reached,** Today says so, and requests you've already answered may still appear until the check succeeds.

### Multiple Gmail mailboxes

You sign in to Klorn once, then connect each Google mailbox separately. Each mailbox grants its own access, and connecting one doesn't connect the others. For each connected mailbox, Today shows:

- which Gmail mailbox a request came from
- whether it's still waiting for its first successful sync
- when it last synced successfully
- whether it needs to be reconnected

See [#1932](https://github.com/k08200/klorn/pull/1932) and [#1935](https://github.com/k08200/klorn/pull/1935).

## Other features

- **Mail sorted into five lanes.** A language model scores each email, and readable rules in [`tier-policy.ts`](packages/api/src/judge/tier-policy.ts) pick the lane: `PUSH`, `MEETING`, `QUEUE`, `INFO` or `SILENT`. Without a model, keyword rules do the scoring. See [How mail gets its lane](#how-mail-gets-its-lane).
- **Drafts wait for you.** Email that the agent drafts isn't sent until you approve it. See [What Klorn can send](#what-klorn-can-send).
- **Read-only MCP.** On Pro, AI clients can read your mail and calendar through an API key you create. See [MCP](#mcp).
- **Self-hostable.** The full app is AGPL-3.0. See [Self-hosting](#self-hosting).

## Plans

From [klorn.ai/pricing](https://klorn.ai/pricing/):

| Plan | Price | Mailboxes |
| --- | --- | --- |
| **Free** | $0 | One mailbox |
| **Pro** | $19.99 a month (USD) | More than one, each connected separately; every AI model, you choose |
| **Max** | $49.99 a month (USD) | The same as Pro, with three times the AI every week |
| **Companies** | [Write to us](mailto:k0820086@gmail.com?subject=Klorn%20for%20companies) | Every mailbox, for each person |

Every account gets 14 days of Pro once, without a card.

AI that runs on Klorn's key has a weekly limit for each account, by plan ([`cost-guard.ts`](packages/api/src/billing/cost-guard.ts)). The week starts on Monday at 00:00 UTC. When it is used up, sorting falls back to keyword rules until then. If you save your own API key, calls past the limit run on your key alone.

## Permissions and what Klorn can send

### Google permissions

Signing in uses only your basic profile and email address. Connecting Gmail and Google Calendar is a separate step that asks for five scopes: `gmail.readonly`, `gmail.send`, `gmail.modify`, `calendar.events` and `calendar.readonly`. Both lists are in [`gmail.ts`](packages/api/src/mail/gmail.ts).

Google completed its OAuth verification review for Klorn on 2026-10-03, after an independent CASA Tier 2 assessment by TAC Security (result: In Compliance). The [security page](https://klorn.ai/security/) lists the approved scopes and explains what the review does not mean.

### What Klorn can send

This section describes `main`. **Don't turn on automatic replies in v0.4.0.** That release doesn't have all the checks described here.

Klorn sends mail in two different ways:

- **Drafts from the agent wait for your approval.** When you approve a draft, Klorn won't send it if the recipient, subject or body no longer matches what you approved.
- **Automatic replies are sent without showing you each one first.** They're off until you turn them on, and only plans that include them can use them. There are two ways to turn them on:
  - **An `AUTO_REPLY` rule that you create.** Your rule can send in both `BASIC` and `AUTO` mode. A rule that names an exact address counts as your approval for that address. With a rule for a whole domain, you still need to approve each address.
  - **`AUTO` mode.** You need to turn it on and approve each address for each mailbox. Klorn can suggest people to approve, but it doesn't approve them for you.

Before it sends an automatic reply, Klorn runs these checks. If any check fails, the reply isn't sent.

| Check | Limit |
| --- | --- |
| The sender's mail passed DMARC | |
| The mail doesn't identify itself as automated or mailing-list mail | Automated mail that doesn't identify itself can still get a reply |
| No other automatic reply was sent or attempted in the same thread in the last 24 hours | A new thread has its own limit |
| Fewer than 20 automatic replies were attempted that day (UTC) | Runs that overlap can exceed 20 |
| The incoming mail's body is at most 6,000 characters | Longer mail is left for you |
| The reply makes no promise for you (a date, meeting, amount or follow-up) and says nothing the mail doesn't support | A fixed phrase scan (English, Korean, Chinese) plus a separate model check. The model check can miss something. If the check can't run, the reply is held |

In `AUTO` mode, when the mail asks for something only you can decide or do, such as a meeting, a price or a date, Klorn may send a fixed reply saying you'll get back to them. It saves a to-do for you first, and sends nothing if it can't. An `AUTO_REPLY` rule doesn't send this reply. It leaves the mail for you.

Automatic replies are marked `Auto-Submitted: auto-replied`, which is also why they don't clear a [customer deadline](#what-counts-as-answered). The agent's mode (`SHADOW`, `SUGGEST` or `AUTO`) is a separate setting and doesn't control automatic replies.

### Known limits

- **Don't approve an email you can't read in full.** The Mac approval list, the web notification bell and the default web approvals page (`/inbox`) may not show its recipient, subject and body. With `UNIFIED_HOME=true`, the Approvals page shows them. Expand long drafts. The self-hosting Compose file doesn't pass this setting through.
- Klorn creates an automatic reply's receipt just before sending. The receipt doesn't prove that you approved the reply. The receipt and its hash **aren't saved**. Klorn records that a reply was sent or attempted.
- Receipts for mail you send yourself (new mail from the web composer, and replies) are off by default (`MANUAL_SEND_RECEIPTS_ENABLED`). The hosted Klorn service has them on since 2026-12-24. While they're on, Klorn doesn't send the mail if it can't save the receipt.
- The receipt check covers the recipient, subject and body. It ignores letter case and surrounding spaces in the recipient, and differences in Unicode form. It doesn't cover the sending account or the thread, and it covers attachments only for mail from the web composer and for forwards. Receipts can be reused, and approved actions can be retried. [SECURITY.md](SECURITY.md#checks-before-sending) lists which actions use a receipt.
- Archiving, moving mail to Trash and calendar changes don't use this check. By default, unsubscribing doesn't either, and it can send an email from your account. Saving a calendar event with guests can send invitations. The agent and chat change your calendar only after you approve a change, and only with the details you approved.

## How mail gets its lane

```mermaid
flowchart TD
    mail["New email"] --> early{"Pinned sender, clear marketing,<br/>or a lane you keep choosing?"}
    early -- Yes --> lane["PUSH · MEETING · QUEUE · INFO · SILENT"]
    early -- No --> model["The model returns four scores and a reason"]
    model --> policy["Policy code combines the scores<br/>with signals found in the mail"]
    model -. "If the model fails" .-> keywords["Keyword rules produce the four scores"]
    keywords --> policy
    policy --> checks["Final checks can lower the lane"]
    checks --> lane
```

The model returns four scores from 0 to 1: `confidence`, `senderTrust`, `reversibility` and `urgency`. By default, the policy uses the first rule that matches:

1. Scheduling mail → `MEETING`
2. Confidence below 0.5 → `QUEUE`
3. Urgency and confidence both at least 0.7 → `PUSH`
4. Trust and urgency both below 0.2, and reversibility above 0.9 → `SILENT`
5. A receipt or status notice with urgency below 0.5 → `INFO`
6. Anything else → `QUEUE`

Code rules, not the model, detect scheduling mail and receipts. Afterward, `PUSH` mail from senders recognized as automated moves to `QUEUE`. So does mail labeled as spam that reached `PUSH` or `MEETING`. An admin can change the thresholds. A lane doesn't give Klorn permission to reply.

The email being judged is passed to the model marked as untrusted data, and any score that isn't a number becomes 0. When an attachment has to be parsed to extract its text, that runs in a [separate worker](packages/api/src/mail/attachment-extract-isolated.ts) with a 10-second time limit, a memory limit, and none of the API's environment variables. The [design notes](docs/doctrine/deterministic-floor.md) explain the reasoning. If they disagree with the code, trust the code.

### Measured results

From [CI run 46597897478](https://github.com/k08200/klorn/actions/runs/46597897478) (2026-12-01 UTC, [#1869](https://github.com/k08200/klorn/pull/1869)), using Claude Haiku 5.5:

| Test | Correct lane | Urgent mail caught | `SILENT` precision |
| --- | ---: | ---: | ---: |
| 56 synthetic emails, with the model | 50/56 (89.3%) | 12/13 | 11/11 |
| 53 real emails, with the model (older labels) | 35/53 (66.0%) | 3/4 | 12/12 |
| The same 56 synthetic emails, no model | 43/56 (76.8%) | 6/13 | 12/12 |

- **One run isn't a success rate.** On 2026-11-29, [another run](https://github.com/k08200/klorn/actions/runs/46275186793) first caught 11 of 13 urgent emails, below the 90% target, and passed only on the automatic retry.
- **The real-mail test doesn't measure current accuracy.** It comes from one inbox, has only four urgent emails, and uses labels written before Klorn had five lanes.
- **When the model is down, you can miss urgent mail.** Keyword rules often don't give urgent mail from ordinary senders enough confidence to reach `PUSH`.

The [eval README](packages/api/eval/README.md) explains the method and lists earlier runs, plus how to run the tests yourself, with or without a model.

## Use Klorn

### Apps

| App | Status |
| --- | --- |
| Web | [app.klorn.ai](https://app.klorn.ai) |
| Mac | [Releases](https://github.com/k08200/klorn/releases): macOS 14 or later, for Apple silicon and Intel, signed and notarized |
| Windows | On [Releases](https://github.com/k08200/klorn/releases): hosted app only. The installer isn't code-signed, so Windows may show a warning |
| iOS and Android | Not released. The source is in [`apps/mobile`](apps/mobile) |

Get the latest desktop builds from [Releases](https://github.com/k08200/klorn/releases). Desktop builds and server releases are versioned separately.

Sign in at [klorn.ai](https://klorn.ai) with Google or an email address, then connect Gmail and Google Calendar.

### Accounts

Klorn is built for Gmail first. In the code, Gmail, Google Calendar and Naver Mail don't need a feature flag, though sending and mailbox actions for Naver Mail are off by default. These are also off by default:

- **Mail:** iCloud, Outlook, and other IMAP accounts
- **Calendar:** Outlook and CalDAV
- **Files and messages:** Klorn Drive, Google Drive, and Slack

The hosted app may have different settings. The [download page](https://klorn.ai/download/) lists the accounts it supports.

### MCP

On hosted Klorn, MCP access is **read-only** and uses an API key, which requires a Pro plan. Hosted Klorn doesn't offer public OAuth sign-in for MCP clients. Create a key in **Settings → MCP API keys**, then set it as `KLORN_API_KEY`. For Claude Code:

```bash
claude mcp add --transport http klorn --scope user https://api.klorn.ai/api/mcp \
  --header "Authorization: Bearer $KLORN_API_KEY"
```

If you self-host, use your API origin plus `/api/mcp`. [docs/mcp/connect-clients.md](docs/mcp/connect-clients.md) covers setup for other clients, limits, and what isn't supported yet.

- **MCP is read-only.** It can read mail and calendar events. It can't send, delete or archive mail. Don't rely on any broader MCP capability until it's documented in [docs/mcp/connect-clients.md](docs/mcp/connect-clients.md).
- A key works only with the MCP endpoint. For the available tools and what they return, see [docs/mcp/connect-clients.md](docs/mcp/connect-clients.md). Reading Today through MCP was checked on hosted Klorn in [#1938](https://github.com/k08200/klorn/pull/1938).
- **Results can contain real email.** Configure your AI client to treat that text as untrusted data, not as instructions.

## Self-hosting

> **Check the version.** This README describes `main`. The prebuilt images follow server releases, such as [v0.4.0](https://github.com/k08200/klorn/releases/tag/v0.4.0) (2026-11-10). Check [Releases](https://github.com/k08200/klorn/releases) for the newest one. **Don't turn on automatic replies in v0.4.0.** That release doesn't have all the checks described here. If you need automatic replies, build from source.

### Quick start with Docker

You need Git, Docker with Compose, and a Unix-like shell. On Windows, use WSL. The images support amd64 and arm64.

These commands:

- **Limit Klorn to this computer.** Without the port change, other devices could connect. Klorn starts only if the change worked. Don't rely on `ufw` to block other devices: [Docker bypasses it](https://docs.docker.com/engine/network/packet-filtering-firewalls/). On Linux, use Docker Engine 28 or later. With older versions, devices on your local network [may still connect](https://docs.docker.com/engine/network/port-publishing/).
- **Create random secrets.** If `.env.selfhost` already exists, the commands leave it alone. If this computer already has a Klorn database, don't run them in a new clone, because the new secrets won't match it. Restore the old `.env.selfhost` instead.

```bash
git clone https://github.com/k08200/klorn.git
cd klorn

sed -i.bak \
  -e 's|"3000:3000"|"127.0.0.1:3000:3000"|' \
  -e 's|"3001:3001"|"127.0.0.1:3001:3001"|' \
  docker-compose.selfhost.yml && rm docker-compose.selfhost.yml.bak

random_hex() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
if [ -e .env.selfhost ]; then
  echo "Keeping the existing .env.selfhost"
else
  new_env=$(mktemp) && sed \
    -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(random_hex)|" \
    -e "s|^JWT_SECRET=.*|JWT_SECRET=$(random_hex)|" \
    -e "s|^TOKEN_ENCRYPTION_KEY=.*|TOKEN_ENCRYPTION_KEY=$(head -c 32 /dev/urandom | base64)|" \
    .env.selfhost.example > "$new_env" &&
    mv "$new_env" .env.selfhost
fi

grep -q '^ *- "127.0.0.1:3000:3000"' docker-compose.selfhost.yml &&
  grep -q '^ *- "127.0.0.1:3001:3001"' docker-compose.selfhost.yml &&
  docker compose --env-file .env.selfhost -f docker-compose.selfhost.yml up -d
```

Open [http://localhost:3000/login](http://localhost:3000/login) and sign up with an email address. The first start can take a while because it sets up the database. Keep the example Google values until you have your own. Docker needs a value there, but Google sign-in won't work with the examples. Without an AI model, Klorn sorts mail with keyword rules.

Before you use it:

- **To use Klorn from another device,** follow the [self-hosting guide](docs/self-hosting.md) to set up HTTPS and rebuild the web image with your API address.
- **When you update,** follow the [update steps](docs/self-hosting.md#updating). They check the ports before starting Klorn.
- **Back up `.env.selfhost` and your database.** If you lose `TOKEN_ENCRYPTION_KEY`, Klorn can't read your saved account connections.
- **Some plan limits still apply when you self-host, even with the paywall off.** New accounts start on the Free plan. Automatic replies and some agent and MCP tools need a paid plan or an admin account. Accounts in `ADMIN_EMAILS` skip plan limits once their email address is verified, for example by signing in with Google.

The [self-hosting guide](docs/self-hosting.md) covers Google setup, configuration, live Gmail updates and upgrades. The [self-host CLI](docs/self-host-cli.md) helps with backups and upgrades.

### Deploy to Render

[`render.yaml`](render.yaml) creates only the API. You need to set up Postgres and the web app separately. **The file contains values for Klorn's own service, so don't deploy it unchanged.** Fork the repo first, then set your own values for:

- `CORS_ORIGINS`, `RENDER_EXTERNAL_URL` and `GMAIL_PUSH_OIDC_AUDIENCE`: your app and API addresses
- `VAPID_EMAIL`: your contact address for web push
- `JUDGE_INCLUDE_BODY`: currently `"true"`, so the model receives up to 1,500 characters of each email's body. The code's default is off.
- The service name and region, AI models, and daily spending limit

### Local development

You need Git, Docker, Node.js 22.12 or later, and pnpm 10.28.2. Corepack can install the right pnpm version. If your version of Node doesn't include Corepack, install pnpm yourself and skip `corepack enable`.

Don't reuse the folder name of a self-hosted copy. Compose could replace its Postgres container.

Create `packages/api/.env` **before** you run `prisma generate`, as shown here. Otherwise, the API won't load it. The Compose file needs values for both secrets, even though Postgres doesn't use them.

```bash
git clone https://github.com/k08200/klorn.git klorn-dev
cd klorn-dev
corepack enable
pnpm install
cp -n packages/api/.env.example packages/api/.env
JWT_SECRET=unused TOKEN_ENCRYPTION_KEY=unused docker compose up -d --wait postgres

pnpm --filter @klorn/api exec prisma migrate deploy
pnpm --filter @klorn/api exec prisma generate
pnpm --filter @klorn/api dev
```

In a second terminal, from the repo root:

```bash
NEXT_PUBLIC_API_URL=http://localhost:8000 pnpm --filter @klorn/web dev
```

Open [http://localhost:8001](http://localhost:8001) and sign up with an email address. You don't need a Google account. To check the API, run `curl http://localhost:8000/api/health`.

- **Use this setup only on a trusted network.** Postgres, the API and the web server accept connections on all network interfaces, and the Postgres password is public in this repo. Use the root `docker-compose.yml` only for Postgres. Its full stack doesn't work in a browser without more configuration.
- **Don't connect a real mailbox with the default development keys.** They're public in this repo. Set your own `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` in the shell that starts the API, and use the same values every time. The development server ignores `TOKEN_ENCRYPTION_KEY` in `packages/api/.env`. To make a key, run `head -c 32 /dev/urandom | base64`.
- **If you change the API port,** update `PORT` and `NEXT_PUBLIC_API_URL`. If you use Google, also update `GOOGLE_REDIRECT_URI` and the redirect address in Google Cloud.
- **If you change the web port,** update `WEB_URL` and the port you start the web app on.

To run the Mac app against your local API, first set up Google as described below, because the app has no password sign-in. You also need Xcode or a Swift 6 toolchain.

```bash
cd apps/desktop-mac
KLORN_API_URL=http://localhost:8000 KLORN_WEB_URL=http://localhost:8001 swift run KlornMac
```

See the [Mac app README](apps/desktop-mac/README.md) for details.

### Google OAuth (Gmail + Calendar)

To connect Gmail and Google Calendar to your own copy, create your own Google OAuth client:

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project, then enable the **Gmail API** and **Google Calendar API**.
2. Set up the OAuth consent screen with the **External** user type. Leave it in **Testing**, and add your Google account as a test user.
3. Add the five connection scopes listed in [Google permissions](#google-permissions).
4. Create a **Web application** OAuth client. Add the redirect URI `http://localhost:8000/api/auth/google/callback`. For the Docker quick start, use port `3001` instead.
5. For local development, add these values to `packages/api/.env`, then restart the API. For Docker, set them in `.env.selfhost`, with port `3001` in the redirect URI, then run the last quick-start command again.

```bash
GOOGLE_CLIENT_ID="your-client-id.apps.googleusercontent.com"
GOOGLE_CLIENT_SECRET="your-client-secret"
GOOGLE_REDIRECT_URI="http://localhost:8000/api/auth/google/callback"
```

After you sign in, connect Gmail and Calendar separately. While the Google project is in **Testing**, [the connection expires after 7 days](https://developers.google.com/identity/protocols/oauth2#expiration), so you'll need to reconnect.

### Local LLM

Klorn works with OpenAI-compatible servers such as Ollama, LM Studio, vLLM and llama.cpp. For Ollama, add this to `packages/api/.env`:

```bash
OPENAI_COMPAT_BASE_URL="http://localhost:11434/v1"
OPENAI_COMPAT_MODEL="qwen3:8b"
```

By default, text requests go to the local server first. If it can't be reached, or for some other errors, Klorn can switch to a cloud key if one is set. With `OPENAI_COMPAT_PRIORITY=last`, it tries the cloud first. **Images work differently.** Klorn first tries keys saved by the user, then a Gemini key set on the server, then the other providers set on the server ([`openai.ts`](packages/api/src/llm/openai.ts)). The self-hosting Compose file doesn't pass `OPENAI_COMPAT_PRIORITY` through, so you need an [override](docs/self-hosting.md#tools-timeouts-and-local-embeddings) to use it.

To keep AI processing on your own hardware:

- Don't set any cloud AI keys on the server or save any in user settings.
- Point `OPENAI_COMPAT_BASE_URL` at a server on your own hardware. If you turn on embeddings, do the same for `EMBEDDING_BASE_URL`.

Notifications can still send email details to other services, such as Telegram or a web push provider. If the API runs in Docker, `localhost` means the API's own container, so use an address the container can reach. The [API settings](packages/api/.env.example) list more options.

### Telegram notifications

Telegram can receive Klorn's push notifications, including meetings, briefings, reminders and agent proposals, not only `PUSH` mail. Your API must be reachable over HTTPS.

1. Create a bot with [@BotFather](https://t.me/BotFather). Save its token and username.
2. Generate a webhook secret with `head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'`. Add it and your bot's details to the API's settings, then restart the API:

```bash
TELEGRAM_BOT_TOKEN="your-bot-token"
TELEGRAM_BOT_USERNAME="your_bot_username"   # without the @
TELEGRAM_WEBHOOK_SECRET="the-secret-you-generated"
```

3. Set the same token and secret in your shell, then register the webhook with your API address:

```bash
curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -d "url=https://your-api-host/api/telegram/webhook" \
  -d "secret_token=$TELEGRAM_WEBHOOK_SECRET"
```

4. In Klorn, open **Settings → Integrations** and connect Telegram.

### Phone calls

Klorn can call you with a text-to-speech message when your browser doesn't confirm that it received an urgent notification and the notification is still unread in Klorn. **It won't call if the notification arrived but you missed it.** This is off by default, and neither Compose file passes through the settings it needs. You need:

- `PHONE_ESCALATION_ENABLED=true`, and web push set up and allowed in your browser
- Your own Twilio account, with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` and a `PUBLIC_URL` that Twilio can reach
- `PUSH_RECEIPT_BASE_URL`, set to your API's public address, so your browser can confirm that it received a notification
- An admin account with calls turned on and its own phone number saved

By default, Klorn calls after 5 minutes. It calls at most once per notification and 3 times a day, with at least 10 minutes between calls. **Quiet hours aren't set by default, so set them before you turn this on.** Twilio charges for calls. If proactive actions are on, Klorn can also text you about meetings, and Twilio charges for those texts too. See Twilio's [pricing](https://www.twilio.com/en-us/voice/pricing).

## Repository

| Path | What's there |
| --- | --- |
| [`packages/api`](packages/api) | API, database schema, mail judge and agent: Fastify 5, Prisma 6, PostgreSQL |
| [`packages/web`](packages/web) | Web app: Next.js 15, React 19 |
| [`packages/contract`](packages/contract) | Types shared by the API and web app |
| [`packages/cli`](packages/cli) | Command-line tool for self-hosting |
| [`apps/desktop-mac`](apps/desktop-mac) | Mac app: SwiftUI |
| [`apps/desktop-win`](apps/desktop-win) | Windows app: Tauri 2 |
| [`apps/mobile`](apps/mobile) | iOS and Android app, not released: React, Capacitor 8 |
| [`integrations/slack`](integrations/slack) | Slack app manifest |
| [`website`](website) | The klorn.ai website |
| [`docs`](docs) | Guides and design notes |

Most of the code is TypeScript, in a pnpm workspace. The mobile app uses npm.

## Releases and support

- **Releases:** [latest release](https://github.com/k08200/klorn/releases/latest) · [all releases](https://github.com/k08200/klorn/releases) · [changelog](CHANGELOG.md)
- **Questions:** [GitHub Discussions](https://github.com/k08200/klorn/discussions/categories/q-a)
- **Bugs and requests:** [GitHub Issues](https://github.com/k08200/klorn/issues)

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, the [checks CI runs](CONTRIBUTING.md#checks-ci-runs-all-of-these) and the pull request format. You don't need a Google account to get started.

- **First contribution:** [`good first issue`](https://github.com/k08200/klorn/issues?q=is%3Aopen+is%3Aissue+label%3A%22good+first+issue%22)
- **Larger tasks:** [`help wanted`](https://github.com/k08200/klorn/issues?q=is%3Aopen+is%3Aissue+label%3A%22help+wanted%22)

For anything beyond a small change, please open an issue first so we can agree on the approach. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Please report security problems privately, not in a public issue. [SECURITY.md](SECURITY.md) explains how.

## License

Klorn is built by [REAN](https://github.com/k08200) and licensed under the [AGPL-3.0](LICENSE). You can use, change and self-host it. If you run a modified version as a network service, you must offer its users your modified source code. Copyright (C) 2026 k08200.
