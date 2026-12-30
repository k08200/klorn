# Security

Klorn reads email from people you may not know or trust. An email can also be
written to manipulate the software that reads it. This document explains what
the code checks, what it doesn't protect against, and how to report a
vulnerability.

It describes `main` with its default settings. Releases can be different.
**Don't turn on automatic replies in v0.4.0.** It doesn't have all the checks
described here.

## Email is untrusted input

**Prompt injection is in scope.** Please tell us if text in an email,
attachment, calendar event or other outside content can make Klorn do
something its user didn't allow.

- When Klorn judges or summarizes an email, it marks that email's sender,
  subject and text as untrusted. It also neutralizes fake markers in them
  ([`untrusted.ts`](packages/api/src/untrusted.ts)). This can make an attack
  harder, but **it isn't a security boundary**.
- To sort an email, the model returns scores and a reason. Code chooses the
  lane ([`tier-policy.ts`](packages/api/src/judge/tier-policy.ts)). An email
  can still influence its scores, and so its lane.
- Text extraction that requires parsing an attachment runs in a
  [separate worker](packages/api/src/mail/attachment-extract-isolated.ts)
  with a time limit, a memory limit, and none of the API's environment
  variables.

### What a model's output can affect

An email may influence anything a model writes or decides:

- **By default:** lanes, reasons, notifications, summaries, commitments,
  briefings, and drafts you ask for
- **With automatic replies on:** the text of replies sent without your review.
  In `AUTO` mode, the model's scores can also help decide whether to reply.
  A check holds a reply that promises something for you or states something
  the mail doesn't support. Part of that check is a model, so it can miss one.
- **When the agent runs:** its proposals and notifications, and the tools it
  uses. `SUGGEST` is its default mode.
- **With MCP write tools on:** the AI client you connect can mark mail as
  read, change lanes and create drafts.

Before you turn on a feature that lets Klorn or an AI client act for you,
consider what could happen if an email influenced it.

## What Klorn does in the background

Klorn's server syncs and sorts mail in the background. By default, it can mark
clear marketing mail as read in Gmail and send notifications.

Automatic replies are off until you set them up. Once they're on, you don't
approve each message. See [What Klorn can send](README.md#what-klorn-can-send)
for who can get a reply, the checks, and their limits.

## Checks before sending

The [tool executor](packages/api/src/agentcore/tool-executor.ts) rejects
`send_email` unless it has a receipt that matches its action, version,
recipient, subject and body. It has no permanent-delete or forward action. Not
everything goes through the tool executor:

| Action | Receipt |
| --- | --- |
| Email drafted by the agent | Created when you approve it, saved, and checked on each attempt |
| Automatic reply | Created and checked just before sending, but not saved |
| Email you send yourself: new mail from the web composer (`/compose`), `/send` and `/:id/reply`, or an email to unsubscribe | Saved and checked only if `MANUAL_SEND_RECEIPTS_ENABLED` is on (off by default; on in the hosted service since 2026-12-24). While it's on, nothing is sent if the receipt can't be saved |
| Smart reply | Saved and checked. Smart replies are off by default |
| Forward | Saved and checked. Forwarding is off by default (`COMPOSE_V2_ENABLED`) |
| Calendar changes, including any invitations they send | None. The agent and chat change the calendar only for a change you approved, with the same details |
| Archiving, moving to Trash, read state and labels | None |
| One-click unsubscribe, drafts created through MCP, account emails and notifications | None |

### What a receipt doesn't prove

- **That you saw the email.** Some approval screens may not show all of it.
  Read the [known limits](README.md#known-limits) before you approve an email.
- **That you approved an automatic reply.** Klorn creates that receipt itself.
- **That the email is exactly the same.** The check ignores the recipient's
  letter case and outer spaces, and differences in Unicode form (NFC). It
  doesn't cover the sending account or the thread. It covers attachments only
  for mail from the web composer and for forwards.
- **That the email was sent only once.** Receipts aren't single-use, and
  approved actions can be retried.

### Deleting data

Deleting a Gmail message in Klorn moves it to Trash. **Deleting a Gmail draft
is permanent.** Deleting your Klorn account or data permanently removes that
data from Klorn.

## Claims and how to disprove them

Each claim is for the default settings. The table says what would disprove it,
and which test checks it. Read the code too, because a passing test covers
only what it checks.

| # | Claim | What would disprove it | Test |
| --- | --- | --- | --- |
| C1 | The email judge uses the model for scores and a reason. Code chooses the lane. | A lane returned by the model is used as the email's lane. | No direct test yet. Start with [`poc-judge.ts`](packages/api/src/judge/poc-judge.ts). |
| C2 | If the policy scores an email below 0.5 for confidence, scheduling mail goes to `MEETING` and other mail goes to `QUEUE`. The spam check can then move `MEETING` mail to `QUEUE`. | The email ends up in another lane. | [`tier-policy-v2.test.ts`](packages/api/src/__tests__/tier-policy-v2.test.ts) covers the policy, but not the final checks. |
| C4 | The tool executor doesn't send an email without a matching receipt. | `send_email` reaches a mail provider through the executor without one. | [`tool-executor-floor.test.ts`](packages/api/src/__tests__/tool-executor-floor.test.ts) |
| C5 | For emails sent through the tool executor, the receipt must match the action, version, recipient, subject and body, apart from the differences listed above. | The executor sends an email with another action or version, or with any other change to those fields. | [`attention-floor.test.ts`](packages/api/src/__tests__/attention-floor.test.ts), [`tool-executor-floor.test.ts`](packages/api/src/__tests__/tool-executor-floor.test.ts) |
| C6 | A receipt mismatch is a permanent failure. If Klorn can't save that result, it may try the action again, but it checks the receipt again. | A mismatch is treated as retryable, or a later attempt skips the check. | [`action-outbox.test.ts`](packages/api/src/__tests__/action-outbox.test.ts) covers only cases where the result is saved. |
| C7 | When Klorn retries an approved action, it uses the saved tool, arguments and receipt. The tool itself may still call a model. | A retry changes any of the three. | [`action-outbox.test.ts`](packages/api/src/__tests__/action-outbox.test.ts) checks that the receipt is reused. It doesn't run several retries from start to finish. |
| C8 | Klorn can sort email without a model. | The test can't assign lanes, its score falls below 70%, or one of its safety checks fails. | [`judge-eval-set.test.ts`](packages/api/src/__tests__/judge-eval-set.test.ts). Scores between 70% and the published 76.8% would still pass. |
| C9 | `describePolicy()` returns copies of the default lane thresholds (`thresholds`), the ones in use (`effective`), sender-shortcut settings, keyword scores and escalation settings. It isn't the whole policy. | An `effective` threshold or another listed setting is different from the one in use, or changing a copy changes the setting. | [`ontology.test.ts`](packages/api/src/__tests__/ontology.test.ts) |
| C10 | Emails sent through the tool executor are text only. | `send_email` accepts an attachment, or the executor passes one to the mail provider. | [`agent-send-text-only.test.ts`](packages/api/src/__tests__/agent-send-text-only.test.ts) |

C3 was about the retired `AUTO` lane, so it was removed. The other numbers
haven't changed.

Accuracy results in [`packages/api/eval`](packages/api/eval) show how well
Klorn sorts test mail. They don't show that Klorn is secure. Neither does the
lack of a reported incident, or this document.

## Known gaps

This list may not be complete. See also the [limits](README.md#known-limits)
on approvals and receipts.

- **There's no full prompt injection test.** We don't have tests that start
  with a malicious email and check every step through to a real action.
  Contributions are welcome. If a test finds a vulnerability, report it
  privately and don't include it in a public pull request.
- **Klorn has no second factor of its own for admins.** Admin routes check the
  session and the admin role.
- **Sign-up shows whether an address already has an account.** The
  [account enumeration notes](docs/security/account-enumeration.md) explain
  why, and what it would take to change this.

## Data protection

- **Encryption:** Klorn uses AES-256-GCM to encrypt stored OAuth tokens, IMAP
  and CalDAV passwords, users' AI keys and the Slack signing secret
  ([`crypto-tokens.ts`](packages/api/src/crypto-tokens.ts)). **It doesn't
  encrypt stored email content itself.** When you rotate keys, keep the old
  ones until the rotation is finished.
- **Encryption key:** Outside development and test, the API doesn't start if
  an encryption key is missing or doesn't decode to 32 bytes. Replace every
  example secret before you start Klorn.
- **Connections:** Klorn's hosted website, web app and API redirect HTTP to
  HTTPS. If you self-host and allow connections from other devices, set up
  HTTPS with the [self-hosting guide](docs/self-hosting.md#reverse-proxy).
- **User data:** Stored mail, lane decisions, account connections and saved
  receipts include the ID of the user they belong to.
- **Development shortcuts:** The public development keys, built-in localhost
  access and demo user work only when `NODE_ENV` is `development` or `test`
  ([`env.ts`](packages/api/src/env.ts)).
- **AI and notifications:** Klorn sends email content to the AI providers it's
  set up to use. This can include a key that a user saves. Notifications can
  include email details, and use web push, Apple, Google, Telegram or other
  services. See [Local LLM](README.md#local-llm) for how to run AI on your own
  hardware.
- **Analytics and monitoring:** Product analytics are stored in Klorn's
  database. If Sentry is set up, it receives error and performance data. Klorn
  removes the credentials and email addresses it recognizes, but other
  personal text could remain. Billing pages also load Paddle.

## Reporting a vulnerability

**Please report vulnerabilities privately. Don't open a public issue or pull
request.**

- Use [GitHub's private reporting form](https://github.com/k08200/klorn/security/advisories/new), or
- Email **k0820086@gmail.com**.

Include a description and steps to reproduce the problem. Don't test on other
people's accounts or data. You'll get an acknowledgment within a few days.
Problems with sending checks and token encryption are fixed first.

## Reviews

- **2026-07-20:** Internal security audit, followed by fixes.
- **2026-10-03:** Google completed its OAuth verification review for Klorn,
  after an independent CASA Tier 2 assessment by TAC Security (result: In
  Compliance). The [security page](https://klorn.ai/security/) explains what
  the review does not mean.
