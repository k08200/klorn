# Deterministic floor

**Status:** Active doctrine. Adopted 2026-06-04 in response to the dev.to
thread on the firewall classifier (PR #468 follow-up).

This note explains the design. For what the code does now and its limits, see
[SECURITY.md](../../SECURITY.md#checks-before-sending).

**One-line:** Actions that can be undone with one click don't need a receipt.
For actions that can't, the design uses a hash of the **output artifact**: the
fields that will be sent. When the agent sends an email, the tool executor
refuses if those fields don't match the receipt. A receipt doesn't always mean
the user approved the email. Automatic replies get one just before sending.

## The line

> Any action that cannot be undone with a single user click.

The test is *client-side undo capability*, not "irreversible" in the
abstract. If the user can undo it from their inbox in one motion,
classifier confidence is enough. If they can't, we need a floor.

## The list (Klorn email domain)

| Action | Why on the floor |
|---|---|
| `send_email` | Gmail "Undo send" is 30 seconds. After that, irreversible. |
| `delete_permanent` | Hard delete skipping Trash — no recovery path. |
| `forward_external` | Same network effect as send to an outside party. |

### NOT on the floor (no receipt or hash check)

- Archive (un-archive is one click)
- Move to Trash (recover from Trash is one click)
- Apply / remove label
- Mark read / unread
- Tier override (`SILENT` ↔ `QUEUE` ↔ `PUSH` — just re-classify)
- Snooze

These are reversible client-side. Adding a deterministic floor to them
would be over-engineering.

## Why this shape

The dev.to commenter named the threat in the crypto domain as
**agent-vs-ABI mismatch**: the agent narrates a high-level intent
("swap 1 ETH for USDC on Uniswap") and the ABI decode of the calldata
shows a different router, wrong slippage, or approval to the wrong
contract. The agent isn't lying — natural language is lossy by
definition. The cure isn't to verify the narration, it's to **stop
signing on the narration** and sign on the deterministic artifact
(the calldata) instead.

For Klorn's email domain the deterministic artifact is `payloadHash`:

- `send_email`: `sha256(canonical({ to, subject, body }))`
- `delete_permanent`: `sha256(canonical({ gmailId }))`
- `forward_external`: `sha256(canonical({ gmailId, to }))`

Canonical = NFC normalize text, trim+lowercase email addresses, include the
schema version and action as fields, then JSON.stringify in a fixed key order.

For an agent draft, the `ActionReceipt` is created at `/approve` time and pins
this hash. For an automatic reply, it's created just before sending, so it
doesn't prove that the user approved the reply. At execute time, `send_email`
recomputes the hash and calls `verifyReceipt`. A mismatch throws, and the
email isn't sent. The other two actions aren't implemented.

## How to add a new floor action

If you find yourself adding a tool whose effect cannot be undone with
one click, you have three things to do:

1. Justify in the PR description **why client-side undo is impossible**.
   ("Gmail API has no reversal endpoint for this operation" is the
   shape of an acceptable answer; "it would be annoying to undo" is not.)
2. Add a matching `*PayloadHash` function in
   [`packages/api/src/judge/attention-floor.ts`](../../packages/api/src/judge/attention-floor.ts)
   whose canonical body covers every field the action will send to Gmail.
3. Wire the new action into `tool-executor.ts` to refuse execution
   without a verified `ActionReceipt`.

## What this doctrine does NOT cover

- **Plan-stale revocation.** The dev.to commenter raised this — when a
  multi-step plan goes partly stale, do you abort and rebuild or let
  the surviving prefix continue? Klorn doesn't ship multi-step action
  plans yet (each action is a single tool call), so the
  question is moot today. When we ship multi-step plans, the
  architectural commit will be preceded by instrumenting both
  strategies and measuring — not picking by intuition.
- **Receipt storage and audit trail.** Receipts for approved agent actions are
  saved on `PendingAction` and `ActionOutbox`. Automatic-reply receipts aren't
  saved. See below for user-initiated sends.
- **Schema version migration.** Changing `RECEIPT_SCHEMA_VERSION` makes every
  pending receipt invalid. An action with an old receipt fails and isn't sent.
  Add a CHANGELOG entry when this happens.

## Related code

- [`packages/api/src/judge/attention-floor.ts`](../../packages/api/src/judge/attention-floor.ts) — types, payload hashes, mint, verify.
- [`packages/api/src/judge/attention-input-hash.ts`](../../packages/api/src/judge/attention-input-hash.ts) — input-hash binding from PR #468 (the input side of this same property).
- [`packages/api/src/__tests__/attention-floor.test.ts`](../../packages/api/src/__tests__/attention-floor.test.ts) — stability + sensitivity + cross-action refusal tests.

## User-initiated sends (2026-10-16)

The mechanism above is the agent path: the receipt is minted at `/approve`,
stored on `PendingAction` / `ActionOutbox`, and verified by `tool-executor.ts`.
The user's own sends, `POST /api/email/send`, `POST /api/email/:id/reply` and
(since 2026-12-18) `POST /api/email/compose`, never pass through it. They called the provider directly and left no receipt,
which contradicted CLAUDE.md ("send / delete / forward always produce an
ActionReceipt with a payload hash") and the OAuth limited-use disclosure ("every
send is verified against a receipt of the exact content you approved").

For a manual send, the user's confirm is the approval, and the request carries
the approved bytes, so no approve/execute gap spans two requests. These sends use
receipts only when `MANUAL_SEND_RECEIPTS_ENABLED` is on (OFF by default; on in
the hosted service since 2026-12-24). Then,
[`mail/send-receipt.ts`](../../packages/api/src/mail/send-receipt.ts) does this:

1. It mints the same `ActionReceipt` (`v1`, `send_email`,
   `sendEmailPayloadHash({ to, subject, body })`) and writes it to a
   `SendReceipt` row **before** the provider is called. If the write fails, the
   route answers 503 and sends nothing.
2. It verifies the bytes handed to the provider against the receipt. On a
   mismatch the row is settled `REFUSED` and nothing is sent.
3. It settles the row: `SENT` with the provider message id, `REFUSED`, or
   `UNKNOWN` when the provider threw, because the mail may have gone out. A row
   left `PENDING` means the process died mid-send.
4. It returns `receipt: { id, v, action, payloadHash, approvedAt }` in the
   success response. This is additive, and the field is absent while the flag
   is off.

The hash stays `v1` over `{ to, subject, body }`. The reply's thread and
In-Reply-To are resolved by the server from the user's own row, so they are not
agent-supplied reply context. That holds for a `POST /api/email/send` that names
the mail it answers (`inReplyToEmailId`, the web AI-draft reply): the id must be
the caller's own mail, and only its server-read thread and headers are added.
When the request names no account, the reply leaves from the inbox that mail
arrived in, checked as the caller's own like a named one.
The source email id and the account are stored next to the receipt for audit.
`POST /api/email/compose` is wired in the same way (route `compose`, under
the same flag). Its attachments are covered by the hash as a list of
`{ name, type, sha256, size }`, one entry per file (`AttachmentDigest`), sorted
so file order is cosmetic. Like Cc / Bcc, the list joins the canonical object
only when a send has files. So every hash without files is byte-identical to the
v1 hash, and `RECEIPT_SCHEMA_VERSION` is not bumped. No receipt minted before
the change can carry files, so none changes meaning. A device that sends
`confirmedHash` is refused with 409 when the files received differ from what it
hashed. Forward (`forward_external`) covers the original's attachments it
carries the same way, by their attachment ids (`attachmentIds`). Their bytes are
read from the mail's own mailbox, never from the request.
