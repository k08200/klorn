# Klorn

> **An attention firewall for your inbox.**

[![CI](https://github.com/k08200/klorn/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/k08200/klorn/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-v0.4.0-blue.svg)](CHANGELOG.md)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#contributing)

Klorn is an open-source email app that sorts your mail into five lanes and shows why. A language model may score a message, but it doesn't choose the lane. Code does, so you can read the rules, test them, and run them without a model.

**[Sort one email, no account needed](https://app.klorn.ai/playground)** · **[Use the hosted app](https://klorn.ai)** · **[Self-host](#self-hosting)** · **[Read the policy](packages/api/src/judge/tier-policy.ts)** · **[Changelog](CHANGELOG.md)**

[![Klorn on Mac: mail by lane across accounts, with the day's calendar beside it (demo data)](website/media/app-2026-10/today-light-1200.webp)](https://klorn.ai)

<sub>Demo data.</sub>

## Why read the code

- **You can check how scores become lanes.** The model returns four numbers and a short reason. [`tier-policy.ts`](packages/api/src/judge/tier-policy.ts) combines the numbers with signals found in the mail. When no other rule matches, the mail goes to `QUEUE`.
- **The bad results are here too.** The [results below](#measured-results) include a 66% score on real mail and what happens when the model is down. You can reproduce the no-model result without an API key.
- **Email is treated as untrusted input.** The email being judged is marked as untrusted data, and a score that isn't a number becomes 0. Text extraction that requires parsing an attachment runs in a [separate worker](packages/api/src/mail/attachment-extract-isolated.ts) with a 10-second limit, a memory limit, and none of the API's environment variables.
- **Agent mail needs a matching receipt.** The [tool executor](packages/api/src/agentcore/tool-executor.ts) rejects `send_email` without a receipt that matches its recipient, subject and body. [What this doesn't cover](#known-limits) is listed too.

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

The four scores are `confidence`, `senderTrust`, `reversibility` and `urgency`, each from 0 to 1. By default, the policy uses the first rule that matches:

1. Scheduling mail → `MEETING`
2. Confidence below 0.5 → `QUEUE`
3. Urgency and confidence both at least 0.7 → `PUSH`
4. Trust and urgency both below 0.2, and reversibility above 0.9 → `SILENT`
5. A receipt or status notice with urgency below 0.5 → `INFO`
6. Anything else → `QUEUE`

Code rules, not the model, detect scheduling mail and receipts. Routine account notices also have their urgency capped before these rules run. Afterward, `PUSH` mail from senders recognized as automated moves to `QUEUE`. So does mail labeled as spam that reached `PUSH` or `MEETING`. An admin can change the thresholds.

**Learning from you.** If you moved at least two of a sender's recent messages, all to `PUSH` or all to `QUEUE`, Klorn can skip the model for that sender's later mail. The model's own decisions don't count. This shortcut doesn't send mail to `SILENT`. Your corrections are also shown to the model, so they can change its scores.

**Finding stale decisions.** Klorn stores a hash of the sender, subject, snippet and labels with each email decision. If the lane board finds that they changed, it marks the decision as stale and can refresh it in the background. The hash doesn't cover the body or everything else the judge can use, and other screens don't check it.

The [design notes](docs/doctrine/deterministic-floor.md) explain the original reasoning. If they disagree with the code, trust the code.

## The five lanes

| Lane | What it's for | What happens |
| --- | --- | --- |
| **`PUSH`** | Mail that may need you now | Can notify you |
| **`MEETING`** | Scheduling mail | Can notify you, and checks a proposed time against your calendar |
| **`QUEUE`** | Mail to review when you have time (the default) | Usually no notification ([exception](#measured-results)) |
| **`INFO`** | Receipts, confirmations and status notices | Filed, no lane notification |
| **`SILENT`** | Marketing and noise | Filed, not deleted, no lane notification |

Separately, Klorn can notify you about mail in any lane if an attachment's name contains certain text, such as `resume`, `cv`, `profile` or `model`. This is on by default.

A lane doesn't give Klorn permission to reply. That is a [separate choice](#what-klorn-can-send).

## Measured results

These are from [CI run 46597897478](https://github.com/k08200/klorn/actions/runs/46597897478) (2026-12-01 UTC, [#1869](https://github.com/k08200/klorn/pull/1869)), using Claude Haiku 5.5. The no-model row was reproduced locally at `1b778555`.

| Test | Correct lane | Urgent mail caught | `SILENT` precision |
| --- | ---: | ---: | ---: |
| 56 synthetic emails, with the model | 50/56 (89.3%) | 12/13 | 11/11 |
| 53 real emails, with the model (older labels) | 35/53 (66.0%) | 3/4 | 12/12 |
| The same 56 synthetic emails, no model | 43/56 (76.8%) | 6/13 | 12/12 |

`SILENT` precision is the share of mail placed in `SILENT` that belonged there. **In all three tests, the urgent mail that was missed went to `QUEUE`, and none went to `SILENT`.** These are small tests, so this doesn't prove it can't happen.

- **One run isn't a success rate.** Results change between runs. On 2026-11-29, [another run](https://github.com/k08200/klorn/actions/runs/46275186793) first caught 11 of 13 urgent emails and missed the 90% target. The automatic retry caught 12 and passed. That run's real-mail test put 18 emails in `SILENT`, but 2 belonged in `QUEUE` (88.9% precision, below the 90% target).
- **The real-mail test isn't a measure of current accuracy.** The mail comes from one inbox, and only four of the emails are urgent. Most labels were written before Klorn had five lanes, and none are `MEETING`. The test is report-only.
- **When the model is down, you can miss urgent mail.** Keyword rules give urgent mail from ordinary senders too little confidence to reach `PUSH`. A separate keyword check can still notify you about some of it. Automatically judging that mail again after the model recovers is off by default (`FALLBACK_REJUDGE_SWEEP`).

CI runs the synthetic test on pull requests that change the judge, LLM code, eval files or API dependencies. The targets are 80% overall, 90% of urgent mail caught, and 90% `SILENT` precision. If a run misses a target, CI retries it once, and the retry decides. Pull requests from forks skip this test because they can't use the API key. A separate no-model test still runs.

You can run the tests yourself after the install and Prisma steps in [Local development](#local-development).

**Without a model:** leave every AI key and `OPENAI_COMPAT_BASE_URL` unset, including in `packages/api/.env`. Exit code 3 is expected. It means the keyword rules ran instead of the model.

```bash
(cd packages/api && pnpm exec tsx scripts/poc-accuracy.ts --in=eval/judge-eval-set.json --concurrency=2 --delay=0)
```

**With the model:** leave `OPENAI_COMPAT_BASE_URL` unset, including in `packages/api/.env`. This makes paid API calls. Keep the development database running, because Klorn checks its AI spending limit there.

```bash
ANTHROPIC_API_KEY="your-key" pnpm --filter @klorn/api eval:judge
```

See [`eval/README.md`](packages/api/eval/README.md) for the method, earlier runs and model comparisons.

## What Klorn can send

This section describes `main`. **Don't turn on automatic replies in v0.4.0.** It doesn't have all the checks described here.

**Drafts from the agent.** The agent's email drafts wait for your approval. When you approve one, Klorn refuses to send it if the recipient, subject or body no longer matches what was stored for approval.

**Automatic replies.** Klorn sends these **without showing you each one first**. They are available only on plans that include them. There are two ways to turn them on:

- **An `AUTO_REPLY` rule that you create.** It can send in both `BASIC` and `AUTO` mode. A rule that names an exact address counts as your approval for that address. With a rule for a whole domain, you still need to approve each address.
- **`AUTO` mode.** It's off by default. You need to turn it on and approve each address for each mailbox. Klorn can suggest people to approve, but it doesn't approve them for you.

Before sending either kind, Klorn makes these checks. If a check fails, it doesn't send that reply.

| Check | Limit |
| --- | --- |
| The sender's mail passed DMARC | |
| The mail doesn't identify itself as automated or mailing-list mail | Automated mail that doesn't identify itself can still get a reply |
| No other automatic reply was sent or attempted in the same email thread in the last 24 hours | A new thread has its own limit |
| Fewer than 20 automatic replies were attempted that day (UTC) | Runs that overlap can exceed 20 |
| The incoming mail's body is at most 6,000 characters | Longer mail is left for you |
| The reply makes no promise for you (a date, meeting, amount or follow-up) and states nothing the mail doesn't support | A fixed phrase scan (English, Korean, Chinese) and a separate model check. The model check can miss one. A reply the check can't run on is held |

In `AUTO` mode, when the mail asks for something only you can decide or do, such as a meeting, a price or a date, Klorn may send its own fixed reply saying you'll get back to them. It saves that as your to-do first, and sends nothing if it can't. An `AUTO_REPLY` rule doesn't send this reply. It leaves the mail for you.

Automatic replies are marked `Auto-Submitted: auto-replied`. The agent's mode (`SHADOW`, `SUGGEST` or `AUTO`) is a separate setting and doesn't control automatic replies.

### Known limits

- **Don't approve an email you can't read in full.** The Mac approval list, the web notification bell and the default web approvals page (`/inbox`) may not show its recipient, subject and body. With `UNIFIED_HOME=true`, the Approvals page shows them. Expand long drafts. The self-hosting Compose file doesn't pass this setting through.
- Klorn creates an automatic reply's receipt just before sending. It doesn't prove that you approved the reply. The receipt and its hash **aren't saved**. Klorn records that a reply was sent or attempted.
- Receipts for mail you send yourself are off by default (`MANUAL_SEND_RECEIPTS_ENABLED`). Turning them on doesn't cover new mail from the web composer.
- The receipt check covers the recipient, subject and body. It ignores the recipient's letter case and outer spaces, and differences in Unicode form. It doesn't cover attachments, the sending account or the thread. Receipts aren't single-use, and approved actions can be retried. [SECURITY.md](SECURITY.md#checks-before-sending) lists which actions use one.
- Archiving, moving mail to Trash and calendar changes don't use this check. By default, unsubscribing doesn't either, and it can send an email from your account. Saving a calendar event with guests can send invitations. The agent and chat change your calendar only for a change you approved, with the same details.

## Use Klorn

### Hosted

Sign in at [klorn.ai](https://klorn.ai) with Google or an email address. Connecting Gmail and Google Calendar is a separate step.

Hosted Free and Pro accounts have a daily budget for AI that runs on Klorn's key. When it runs out, sorting continues with keyword rules until the budget resets at 00:00 UTC. If you use your own API key, your provider bills you. See [pricing](https://klorn.ai/pricing/).

Google completed its OAuth verification review for Klorn on 2026-10-03, after an independent CASA Tier 2 assessment by TAC Security (result: In Compliance). The [security page](https://klorn.ai/security/) lists the approved scopes and explains what the review does not mean.

### Apps

| App | Status |
| --- | --- |
| Web | [app.klorn.ai](https://app.klorn.ai) |
| Mac | [Download](https://github.com/k08200/klorn/releases/latest/download/Klorn.dmg): macOS 14 or later, for Apple silicon and Intel, signed and notarized |
| Windows | [0.3.0 beta](https://github.com/k08200/klorn/releases/tag/desktop-win-v0.3.0): hosted app only. The installer isn't code-signed, so Windows may show a warning |
| iOS and Android | Not released. The source is in [`apps/mobile`](apps/mobile) |

### Accounts

In the code, Gmail, Google Calendar and Naver Mail don't need a feature flag. For Naver Mail, sending and mailbox actions are off by default. These are also off by default:

- **Mail:** iCloud, Outlook, and other IMAP accounts
- **Calendar:** Outlook and CalDAV
- **Files and messages:** Klorn Drive, Google Drive, and Slack

The hosted app can have different settings. See the [download page](https://klorn.ai/download/) for the accounts it supports.

### MCP

You can connect Klorn to an AI client as an MCP server. Create a key in **Settings → MCP API keys**, then set it as `KLORN_API_KEY`. For Claude Code:

```bash
claude mcp add --transport http klorn --scope user https://api.klorn.ai/api/mcp \
  --header "Authorization: Bearer $KLORN_API_KEY"
```

Claude and ChatGPT can connect by signing in instead of using a key, but only on a server whose operator has turned MCP OAuth on. It is off on hosted Klorn today.

Self-hosted: use your API origin plus `/api/mcp`. Setup for Codex CLI, Cursor, Gemini CLI and the xAI API, plus limits and what is not supported yet: [docs/mcp/connect-clients.md](docs/mcp/connect-clients.md).

- **MCP can't send, delete or archive mail.** It can read mail and calendar events, classify mail and create briefings. A briefing can save a note and send you a notification.
- **Write tools are off by default** (`MCP_WRITE_TOOLS_ENABLED`). If they're turned on, a read-and-write key can mark mail as read, change its lane or create a draft.
- A key works only with the MCP endpoint. Mail lists and full messages come from your primary Gmail account. When the paywall is on, creating or using a key requires a paid plan.
- **Results can contain real email.** Configure your AI client to treat that text as untrusted data, not as instructions.

## Self-hosting

> **Check the version.** This README describes `main`. The prebuilt images follow releases, and the latest is [v0.4.0](https://github.com/k08200/klorn/releases/tag/v0.4.0) (2026-11-10). **Don't turn on automatic replies in v0.4.0.** It doesn't have all the checks described here. To use them, build from source.

### Quick start with Docker

You need Git, Docker with Compose, and a Unix-like shell. On Windows, use WSL. The images support amd64 and arm64.

These commands:

- **Limit Klorn to this computer.** Without the port change, other devices could connect. Klorn starts only if that change worked. Don't rely on `ufw` to block other devices: [Docker bypasses it](https://docs.docker.com/engine/network/packet-filtering-firewalls/). On Linux, use Docker Engine 28 or later. With older versions, devices on your local network [may still connect](https://docs.docker.com/engine/network/port-publishing/).
- **Create random secrets.** If `.env.selfhost` already exists, the commands don't change it. If this computer already has a Klorn database, don't run this in a new clone. The new secrets won't match. Restore the old `.env.selfhost` instead.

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

Open [http://localhost:3000/login](http://localhost:3000/login) and sign up with an email address. The first start can take a while because it sets up the database. Keep the example Google values until you have your own: Docker needs a value there, but Google sign-in won't work with them. Without an AI model, Klorn sorts mail with keyword rules.

Before you use it:

- **To use Klorn from another device,** follow the [self-hosting guide](docs/self-hosting.md) to set up HTTPS and rebuild the web image with your API address.
- **When you update,** follow the [update steps](docs/self-hosting.md#updating). They check the ports before starting Klorn.
- **Back up `.env.selfhost` and your database.** If you lose `TOKEN_ENCRYPTION_KEY`, saved account connections can't be read.
- **Some plan limits apply when you self-host, even with the paywall off.** New accounts are on the Free plan. Automatic replies and some agent and MCP tools need a paid plan or an admin account. Accounts in `ADMIN_EMAILS` skip plan limits after their email address is verified, for example by signing in with Google.

The [self-hosting guide](docs/self-hosting.md) covers Google setup, configuration, live Gmail updates and upgrades. The [self-host CLI](docs/self-host-cli.md) helps with backups and upgrades.

### Deploy to Render

[`render.yaml`](render.yaml) creates only the API. You need to set up Postgres and the web app separately. **The file contains values for Klorn's own service, so don't deploy it unchanged.** Fork the repo first, then set your own values for:

- `CORS_ORIGINS`, `RENDER_EXTERNAL_URL` and `GMAIL_PUSH_OIDC_AUDIENCE`: your app and API addresses
- `VAPID_EMAIL`: your contact address for web push
- `JUDGE_INCLUDE_BODY`: currently `"true"`, so the model receives up to 1,500 characters of each email's body. The code's default is off.
- The service name and region, AI models, and daily spending limit

## Local development

You need Git, Docker, Node.js 22.12 or later, and pnpm 10.28.2. Corepack can install the right pnpm version. If your version of Node doesn't include Corepack, install pnpm yourself and skip `corepack enable`.

Don't use the same folder name as a self-hosted copy. Compose could replace its Postgres container.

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

Open [http://localhost:8001](http://localhost:8001). You'll see the sign-in page, where you can sign up with an email address. No Google account is needed. To check the API, run `curl http://localhost:8000/api/health`.

- **Use this setup only on a trusted network.** Postgres, the API and the web server accept connections on all network interfaces. The Postgres password is public in this repo. Use the root `docker-compose.yml` only for Postgres. Its full stack doesn't work in a browser without more configuration.
- **Don't connect a real mailbox with the default development keys.** They are public in this repo. Set your own `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` in the shell that starts the API, and use the same values every time. The development server ignores `TOKEN_ENCRYPTION_KEY` in `packages/api/.env`. To make a key, run `head -c 32 /dev/urandom | base64`.
- **If you change the API port,** update `PORT` and `NEXT_PUBLIC_API_URL`. If you use Google, also update `GOOGLE_REDIRECT_URI` and the redirect address in Google Cloud.
- **If you change the web port,** update `WEB_URL` and the port used to start the web app.

To run the Mac app with your local API, first set up Google as described below. The app has no password sign-in. You also need Xcode or a Swift 6 toolchain.

```bash
cd apps/desktop-mac
KLORN_API_URL=http://localhost:8000 KLORN_WEB_URL=http://localhost:8001 swift run KlornMac
```

It opens as a standard Mac app with one main window. The default shortcut to bring it forward is `⌥⌘K`. See the [Mac app README](apps/desktop-mac/README.md).

### Google OAuth (Gmail + Calendar)

To connect Gmail and Google Calendar, create your own Google OAuth client:

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project, then enable the **Gmail API** and **Google Calendar API**.
2. Set up the OAuth consent screen with the **External** user type. Leave it in **Testing**, and add your Google account as a test user.
3. Add the five scopes used to connect your account: `gmail.readonly`, `gmail.send`, `gmail.modify`, `calendar.events` and `calendar.readonly`. Signing in uses only your basic profile and email address. Both lists are in [`gmail.ts`](packages/api/src/mail/gmail.ts).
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

By default, text requests use the local server first. If it can't be reached, or in some other error cases, Klorn can switch to a cloud key if one is set. With `OPENAI_COMPAT_PRIORITY=last`, it tries the cloud first. **Images are different.** By default, Klorn first tries keys saved by the user, then a Gemini key set on the server, then the local server, then other keys set on the server. The self-hosting Compose file doesn't pass `OPENAI_COMPAT_PRIORITY` through, so you need an [override](docs/self-hosting.md#tools-timeouts-and-local-embeddings) to use it.

To keep AI processing on your own hardware:

- Don't set any cloud AI keys on the server or save any in user settings.
- Use an `OPENAI_COMPAT_BASE_URL` on your own hardware. If you turn on embeddings, do the same for `EMBEDDING_BASE_URL`.

Notifications can still send email details to other services, such as Telegram or a web push provider. If the API runs in Docker, `localhost` refers to its own container, so use an address that the container can reach. See the [API settings](packages/api/.env.example) for more options.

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

Some email notifications include buttons to move the email to `QUEUE` or `SILENT`. Klorn treats these as your corrections.

### Phone calls

Klorn can call you with a text-to-speech message if your browser doesn't confirm that it received an urgent notification, and the notification is still unread in Klorn. **It won't call if the notification arrived but you missed it.** This is off by default, and neither Compose file passes through the settings it needs. You need:

- `PHONE_ESCALATION_ENABLED=true`, and web push set up and allowed in your browser
- Your own Twilio account, with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` and a `PUBLIC_URL` that Twilio can reach
- `PUSH_RECEIPT_BASE_URL`, set to your API's public address, so your browser can confirm that it received a notification
- An admin account with calls turned on and its own phone number saved

By default, Klorn calls after 5 minutes. It calls at most once per notification and 3 times a day, with at least 10 minutes between calls. **Quiet hours aren't set by default, so set them before turning this on.** Twilio charges for calls. If proactive actions are on, Klorn can also text you about meetings, and Twilio charges for those texts too. Check its [pricing](https://www.twilio.com/en-us/voice/pricing).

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

Most of the code is TypeScript, in a pnpm workspace. The mobile app uses npm. See [CONTRIBUTING.md](CONTRIBUTING.md#checks-ci-runs-all-of-these) for the checks that CI runs.

## Writing

- [I don't trust the LLM to classify my email. So I don't let it.](https://dev.to/k08200/i-dont-trust-the-llm-to-classify-my-email-so-i-dont-let-it-55d9) Why the model scores mail but doesn't choose the lane.
- [Confidence is enough to decide. It's not enough to do.](https://dev.to/k08200/confidence-is-enough-to-decide-its-not-enough-to-do-8ck) Why sending mail needs a separate check.
- [More on the Klorn blog](https://klorn.ai/blog/)

These posts describe Klorn when they were written. For how it works now, use this README and the code.

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, checks and pull request format. You don't need a Google account to get started.

- **First contribution:** [`good first issue`](https://github.com/k08200/klorn/issues?q=is%3Aopen+is%3Aissue+label%3A%22good+first+issue%22)
- **Larger tasks:** [`help wanted`](https://github.com/k08200/klorn/issues?q=is%3Aopen+is%3Aissue+label%3A%22help+wanted%22)
- **Questions:** [GitHub Discussions](https://github.com/k08200/klorn/discussions/categories/q-a)

For anything beyond a small change, open an issue first so we can agree on the approach. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Please report security problems privately. Don't open a public issue. [SECURITY.md](SECURITY.md) explains how.

## License

Klorn is built by [REAN](https://github.com/k08200) and licensed under the [AGPL-3.0](LICENSE). You can use, change and self-host it. If you run a modified version as a network service, you must offer its users your modified source code. Copyright (C) 2026 k08200.
