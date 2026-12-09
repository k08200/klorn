# Mail cleanup actions: delete, archive, spam, block, unsubscribe

Status: **decided** by the founder on 2026-11-28 ("정해야 하는 건 권고대로": every
open decision takes the recommended option). This file is the canonical record
for the PR sequence below. Code catches up PR by PR; until a row in
[PR sequence](#pr-sequence) says "shipped", the product behaves as the code
says, not as this file says.

## Request

Delete, clean up, report spam, block a sender and unsubscribe must work inside
Klorn on every surface (web, Windows, mobile, Mac) and by asking the chatbot.

## What existed on 2026-11-28 (origin/main 0a116e30)

- **Unsubscribe** (#1280): header parser `mail/list-unsubscribe.ts`, RFC 8058
  one-click POST, the `EmailMessage.listUnsubscribeMailto/Url/OneClick`
  columns, `POST /api/email/:id/unsubscribe`, the Subscriptions page (dark
  behind `BULK_UNSUBSCRIBE_ENABLED`), shared `mail/unsubscribe-action.ts`. IMAP
  and Outlook never fetch the header.
- **Agent**: `archive_email` / `delete_email` exist only in the risk table
  (`agentcore/agent-logic.ts`); no tool definition, and the executor answers
  "Unknown function".
- **Chat**: read-only tools plus event drafts. The only write (`create_event`)
  is intercepted into an `eventDraft` card. PendingAction cards come only from
  the autonomous agent; their approve route is Pro-gated.
- **Web**: v2 row actions are archive / lanes / later; the reader's More menu
  has Delete (with confirm) and Unsubscribe when a header was parsed; bulk is
  archive only, ≤100, Gmail calls one at a time. Swipe mapping (right = Done,
  left = Later) is LOCKED since 2026-11-14.
- **Mac**: no delete, spam, block or unsubscribe. Done dismisses the attention
  item; the mail stays. No ⌘Z.
- **Telegram** buttons are only `ovr:QUEUE/SILENT`. **MCP** writes are
  mark_read / set_tier / create_draft behind `MCP_WRITE_TOOLS_ENABLED`, and its
  vocabulary "never send / delete / forward" stays.
- **Block** today is Screener BLOCK → `PIN_TIER SILENT` (`SCREENER_ENABLED`
  off) or `POST /:id/pin-tier` SILENT. Mail never moves.
- `EmailRuleAction` ARCHIVE / LABEL / NOTIFY are stored, but only AUTO_REPLY
  and DRAFT_REPLY run.
- **Providers** (seam `mail/providers/types.ts`): Gmail trash / archive work;
  Outlook moves work; IMAP moves are behind `IMAP_MOVE_ACTIONS_ENABLED` (off,
  else 501) and need SPECIAL-USE folders; KLORN is unsupported. No spam action
  anywhere.

## Bugs found (fixed in PR1 unless marked)

1. Outlook single trash / archive left the row in Klorn: the route assumed the
   provider deleted it (Gmail and IMAP do, Outlook's Graph move does not), and
   the Outlook delta skips `@removed`.
2. Undo of linked Gmail and Outlook mail failed: the web sent only `gmailId`,
   the server recovered the account only for IMAP, and an Outlook undo
   re-synced through the Gmail path.
3. Single archive / trash left the attention item OPEN (only bulk resolved
   it), and `/api/inbox/firewall` listed items whose row was gone, so deleted
   mail kept showing on Mac PUSH.
4. A partly failed web bulk archive restored every row and dropped the undo of
   the rows that did leave.
5. Archived spam came back: the spam lane (`SPAM_INTAKE_ENABLED`, default on)
   re-reads the newest `in:spam` each tick, and archiving a spam row is an
   INBOX-removal no-op plus a row delete. **PR2** (spam-lane suppression).
6. The unsubscribe link fallback used `window.open`, a silent no-op in the
   Tauri and Capacitor shells, with a success toast.
7. Swallowed failures: a failed one-click fell through silently; the POST sent
   no User-Agent; the mailto unsubscribe was sent with no receipt; the known
   reason list said `request-failed` where the code returns `request-error`.

## Constraints

- **Google scopes are frozen**: gmail.readonly, gmail.send, gmail.modify,
  calendar.events, calendar.readonly (pinned by
  `google-auth-urls-pinned.test.ts`). No permanent delete (needs
  mail.google.com), no Gmail filters (gmail.settings.basic). Spam is the SPAM
  label through messages.modify, inside gmail.modify. The privacy page gets
  new wording for the same scope; no new scope.
- **Microsoft**: User.Read, Mail.Read, Mail.ReadWrite, Mail.Send. Junk and
  Deleted Items moves are allowed; inbox rules need MailboxSettings.ReadWrite
  (not granted), so a block is enforced in Klorn. Immutable ids are in use.
- **Approval floor** `FLOOR_ACTIONS = [send_email, delete_permanent,
  forward_external]`: archive and trash are not gated. A mailto unsubscribe is
  a send and takes a send receipt (`openSendReceipt`, route "unsubscribe").
- **Guards** every new route and table meets: address-log, caught-error-text,
  db-failure-redaction, ownership-not-found (404, never 403), cohort-gate (new
  route files listed), rls-coverage and data-wipe-fence (new tables),
  like-pattern (`escapeLikePattern`).
- **Learning**: archive / trash / unsubscribe stamp engagement columns only; a
  sender-wide action is not stamped; a block writes a rank-0 PIN only from a
  user's own confirmation (set_tier pollution rules in
  `docs/providers/unified-platform-plan.md`).
- A block resolves at judge rank 0 (PIN SILENT): it never pushes and never
  spends budget.
- **Quota / CPU**: Gmail batchModify (≤1000 ids, 50 units); Graph $batch ≤20,
  ~4 concurrent per mailbox; Render runs on 0.1 CPU, so more than 100 goes
  through the scheduler in chunks.
- **SSRF**: one-click goes through `isSafePushEndpoint` and
  `ssrfSafeHttpsAgent`, follows no redirect, 10 s timeout, and (PR1) port 443
  only.

## Design

1. **One action service** `mail/mail-actions.ts` for every surface:
   `trash | archive | spam | not_spam | unsubscribe | block | unblock` plus
   undo. It always uses the row's stored `linkedInboxAccountId`, resolves
   attention items, writes the ledger, stamps learning only for explicit user
   id selections (never selector-wide), and chunks per provider (Gmail
   batchModify ≤500 per call, Outlook ≤4 concurrent with 429 backoff and
   resumable batches, IMAP coalesced).
2. **Provider seam** `markSpam / unmarkSpam`: Gmail +SPAM −INBOX and the
   reverse; Outlook move to `junkemail` / `inbox`; IMAP `\Junk` move role
   behind `IMAP_MOVE_ACTIONS_ENABLED`; KLORN 501 until E2.
3. **Plans** for selector and chat actions: a server-side dry run, scoped to
   the user, answers a planId, the count, the top senders and a sample. Execute
   needs the planId (idsHash pinned, 15-minute expiry, single use; mismatch or
   expiry → 409). A selector needs at least one narrowing filter, excludes
   starred mail by default, is capped at 1000, and filters by lanes,
   from / fromDomain (exact; public mailbox domains refused via
   `isPublicMailboxDomain`), older-than / received range, list mail /
   promotional, and account.
4. **Block**: `SenderBlock` (mode SPAM by default, or TRASH / ARCHIVE) plus a
   `PIN_TIER SILENT` rule "Block: …"; enforced in the shared post-judge persist
   hook (`judge/email-firewall.ts`, shared by all providers); mail moved by a
   block is logged per user and day as a restorable batch; the spam-lane sweep
   skips blocked senders and Klorn-moved ids; a daily receipt says "N moved by
   your blocks".
5. **Spam-lane suppression**: `syncSpamLane` and persist skip provider ids with
   a live (not undone) `MailActionItem` from the last 30 days. Fixes bug 5.
6. **Unsubscribe**: IMAP fetches `list-unsubscribe` and
   `list-unsubscribe-post`; Outlook reads `internetMessageHeaders` lazily on
   reader open or action and caches it in the existing columns; mailto through
   `openSendReceipt` (route "unsubscribe"); one-click with a User-Agent, port
   443 and host caps for bulk; every unsubscribe is logged "not undoable".
7. **Undo** through the ledger with the stored account: trash → untrash,
   archive → unarchive, spam → not spam, block → unblock (moved mail
   restorable per batch); unsubscribe has no undo and the UI says so; the
   restore re-sync reuses the stored lane (no fresh LLM judge).

### Chat tools (`CHAT_MAIL_ACTIONS_ENABLED`) — nothing executes from the model loop

- `find_mail(selector)`, read-only: count, top senders, sample; untrusted text
  wrapped.
- `propose_mail_action({action, selector | email_ids | "current_email", mode?,
  apply_to_existing?, also_archive?})` → a `MailActionPlan` with source CHAT, a
  summary, and `ChatTurnResult.mailActionDraft` (the same interception as
  `eventDraft`).
- `undo_last_mail_action()` → a card.
- Prompt: never claim it is done; dates through `get_current_time`; refuse
  "everything".
- Examples: "이 발신자 차단해" / "block this sender" / "屏蔽这个发件人" → block the
  current sender, mode spam, apply to existing; "광고 메일 전부 정리해" / "clean up
  all promotions" / "把广告邮件都清理掉" → archive {promotional, lanes
  INFO/SILENT}; "이거 스팸 신고" / "report this as spam" / "把这封举报为垃圾邮件" →
  spam the current mail; "구독 취소해줘" / "unsubscribe me" / "帮我退订" →
  unsubscribe (the card shows the method; a mailto shows the account); "어제 온
  링크드인 메일 다 삭제" / "delete all LinkedIn mail from yesterday" /
  "把昨天领英的邮件全部删除" → trash {fromDomain linkedin.com, received yesterday in
  the user's time zone}; "방금 거 되돌려" / "undo that" / "撤销" → undo the last
  batch.
- Confirm: web chat and the assistant dock card (Confirm / Cancel); Telegram
  inline `mpl:<uuid>:y|n` (64 bytes), checked against the linked chat and the
  plan's owner; the Mac renders the same card from PR7b (flag on) and shows
  "confirm in Klorn" before it; MCP unchanged.

### Data model (expand-only; RLS on and data-wipe fence for each table)

- `MailActionPlan`: id, userId, action, selector Json, emailIds[], idsHash,
  count, source (UI / CHAT / TELEGRAM / MAC), conversationId?, expiresAt,
  consumedAt?, batchId?
- `MailActionBatch`: id, userId, action, source, planId?, status,
  requested / succeeded / failed, undoExpiresAt, undoneAt, createdAt
- `MailActionItem`: batchId, userId, emailId, providerMessageId,
  linkedInboxAccountId?, provider, priorTier?, status, failureCode?,
  restoredMessageId?; index (userId, providerMessageId); purged after 30 days
- `SenderBlock`: userId, scope (SENDER / DOMAIN), value, mode,
  linkedInboxAccountId? (null = all), pinRuleId?, source, appliedCount,
  lastAppliedAt; unique (userId, scope, value)
- Optional `DecisionLabel.reportedSpamAt` and `blockedAt` engagement columns.
  Contract `EmailListItem.unsubscribe` method.

### API

New routes answer the envelope `{ success, data?, error?, code? }`; existing
routes stay byte-identical for the Mac app; all are rate limited; a foreign id
is a 404.

- `POST /api/email/actions` {action, ids ≤100 | planId}
- `POST /api/email/actions/plan`
- `POST /api/email/actions/:batchId/undo`
- `GET /api/email/actions`
- `GET|POST|DELETE /api/email/senders/blocks`
- `POST /api/email/senders/unsubscribe` {sender | emailId, alsoArchive,
  alsoBlock}
- `POST /api/email/actions/plans/:id/confirm|cancel`

### Flags

off / cohort / on, default off, exposed through `/me` like `user.mailV2`:
`MAIL_CLEANUP_ENABLED`, `MAIL_SPAM_ACTIONS_ENABLED`, `SENDER_BLOCK_ENABLED`,
`CHAT_MAIL_ACTIONS_ENABLED`, `LIST_UNSUBSCRIBE_ALL_PROVIDERS`;
`BULK_UNSUBSCRIBE_ENABLED` becomes cohort-capable.

### UI

- **Web / Windows / mobile**: row menu and phone sheet get Delete, Report spam,
  Block sender…, Unsubscribe (swipes unchanged); the selection bar gets Delete,
  Spam and "Select all from this sender"; the INFO / SILENT lane header gets
  "Clean up…" with older-than chips; the reader header gets Unsubscribe for
  list mail, Spam / Block in More; Subscriptions gets a per-row Block and
  multi-select; Settings → Blocked senders; "Recently cleaned" with Restore per
  batch.
- **Mac**: reading-pane toolbar and list context menu get Archive, Delete,
  Report spam, Block sender, Unsubscribe; ⌘⌫, ⇧⌘J; ⌘Z batch undo; an assistant
  card for chat plans.
- **Unsubscribe confirm**: in the UI a one-click button is the confirmation;
  bulk and chat show a card per sender saying it cannot be undone; a mailto
  always shows the recipient, the account and the receipt.

UI conventions from the design session (2026-11-28) for PR3:

- The design session is not redesigning the mail-cleanup entry surfaces;
  build on the merged layouts.
- Phone row sheet `app/email/_v2/row-action-sheet.tsx` (bottom sheet from the
  44 px "More" button): add Delete / Report spam / Block sender / Unsubscribe
  as 44 px rows, destructive items last, with confirm.
- Swipes (`app/email/_v2/row-actions.ts`, `mail-list.tsx`) unchanged.
- Rows: `components/ui/mail-row.tsx` `variant="brief"`,
  `components/ui/monogram-avatar.tsx`, `components/ui/toggle-chips.tsx`,
  `app/email/_v2/lane-chips.tsx`.
- The INFO / SILENT "Clean up…" action goes in `mail-header.tsx` near the
  lane chips; on phone (<600, `max-rail:`) a 44 px target, not inside the
  scrolling chip track.
- Reader: `app/email/[id]/_v2/reader-v2.tsx` (the top-bar More menu holds
  secondary actions on phone); the phone bottom bar in `reader-actions.tsx` is
  exactly three buttons (Reply · Later · Done), so Delete / Spam / Block go in
  the More menu, never the bar.
- Overlays: `components/ui/sheet.tsx`, `components/ui/overlay-portal.tsx`
  (portal at z-[120], above the tab bar and the K button) for confirm cards and
  sheets, `components/ui/menu.tsx` `tall` for 44 px items.

## Founder decisions — LOCKED 2026-11-28

1. Block destination: Spam (per-block option Trash / Archive).
2. Block scope: all connected accounts.
3. Sender-exact by default; a domain block is allowed except for public
   mailbox domains.
4. A block also moves existing mail: a checkbox, on by default.
5. Unsubscribe also archives existing mail by default; block is offered
   separately (RFC 8058 lists may take up to 2 days).
6. Chat: a confirm card for every mutating action (N ≥ 1); the only exception
   is the undo of the user's own last batch.
7. Delete = Trash (30 days, no permanent delete). A single mail: no confirm
   (undo instead). Confirm when more than 20, or when selector-based.
8. Mac Done = archive for mail items (like web) plus ⌘Z; dismiss stays for
   non-mail items.
9. v1 acts on the mail Klorn holds; v2 adds a Gmail-side search for "all mail
   from X".
10. The spam lane (default on) stays; add Not spam / Keep in spam; suppress
    what was reported.
11. Chat bulk unsubscribe: ≤20 senders per card, one-click only; a mailto is
    confirmed per sender.
12. Mail actions are free in the UI and in chat: the new plan-confirm route is
    NOT Pro-gated (the existing PendingAction approve stays as is).
13. No Spam button on Telegram PUSH notifications; Telegram buttons only for
    chat plans.

## PR sequence

| # | PR | Mac release? | Status |
|---|---|---|---|
| PR1 | Fix the existing paths, no flag: undo names the account; Outlook single trash / archive deletes the row, Outlook undo restores through Graph; single archive / trash resolve attention, and the firewall list drops items whose mail is gone; `openExternal` for the unsubscribe link; a partly failed bulk archive keeps the undo of what left; unsubscribe reports skipped methods, User-Agent, port 443, mailto receipt | No | shipped (#1837) |
| PR2 | Ledger, action service, spam seam, `/api/email/actions` routes, plans, spam-lane suppression, privacy copy (`MAIL_CLEANUP_ENABLED`, `MAIL_SPAM_ACTIONS_ENABLED`) | No | shipped (#1886, #1896; flags off) |
| PR3 | Web UI: Delete / Spam in rows, sheet and bulk bar; lane cleanup sheet; Recently cleaned; en / ko / zh | No | shipped (#1891; flags off) |
| PR4 | Sender block (`SENDER_BLOCK_ENABLED`) | No | shipped (#1890; flag off) |
| PR5 | Unsubscribe everywhere (IMAP header, lazy Outlook headers, unsubscribe + archive (+ block), host caps, cohort Subscriptions) | No | shipped (#1889; flags off) |
| PR6 | Chat mail actions (`CHAT_MAIL_ACTIONS_ENABLED`) and Telegram `mpl:` buttons | No | shipped (#1924; flags off) |
| PR7a | Mac toolbar, context menu, shortcuts, ⌘Z, Done = archive for mail | Yes | shipped (#1926; flags off; reaches users with the next Mac release) |
| PR7b | Mac assistant card for chat plans | Yes | shipped (#1929; flag off; reaches users with the next Mac release) |
| PR8 | Agent risk-table `archive_email` / `delete_email` through the action service (HIGH-risk PendingActions) or removed; EmailRule ARCHIVE executes or is hidden; optional Today "clean up N promotions" | No | shipped (#1928): agent mail tools removed, LABEL / ARCHIVE / NOTIFY rules refused; Today clean-up deferred |

Order: PR1 → PR2 → PR3 → (PR4 ∥ PR5) → PR6 → PR7 → PR8.

### PR2 as built (differences from the design above)

- `MailActionPlan.cancelledAt` supports cancel. `MailActionBatch.claimedAt` is
  renewed by the runner; a separate claim token fences local writes.
- More than 100 mails run in the background in chunks of 100: the action answers
  202 with the batch `RUNNING`. An inline action whose local commit fails also
  returns its existing batch as `RUNNING`.
- Startup and a bounded sweep reclaim batches with no claim or a claim older
  than 15 minutes. The history route can also trigger recovery. A chunk is
  written as `IN_FLIGHT` before sending any provider change. Recovery checks
  Gmail labels, the Outlook destination folder, or an IMAP move receipt.
  Verified items finish the local cleanup and ledger in one transaction.
  Unverified items get `RECOVERY_UNCERTAIN` with no second move. This includes
  IMAP moves interrupted before their receipt, and IMAP restores without a
  forward receipt. Untouched `PENDING` items can still run.
- One background batch per user (count check plus the partial unique index
  `MailActionBatch_one_background_run`), at most two background runs per
  process; after a day, recovery still checks in-flight outcomes and marks any
  unstarted items `ABANDONED`.
- Undo claims the batch (`UNDOING`); more than 100 mails undo in the
  background (202); a partial or failed undo goes back to `PARTIAL` for a retry.
- A plan's pinned mails are re-checked when it runs (starred since the dry run,
  or no longer on the needed side of the spam folder → `CHANGED`). A plan is
  given back only when nothing ran (busy, or it failed before its batch was
  written); at most 10 unused plans per user, swept a day after expiry.
- Not spam keeps the row and moves its labels (INBOX in, SPAM out); only trash,
  archive and spam remove rows and suppress the spam lane.
- Learning stamps: `ARCHIVED` for explicit trash / archive picks only; spam and
  not spam stamp nothing until the optional `reportedSpamAt` column exists.
- Undo re-creates Gmail and Outlook rows under their old id without a judge; an
  IMAP restore returns under a new id and is still judged like new mail.
- `docs/oauth-verification/*` were left unchanged: they describe `gmail.modify`
  for labels, read state, archive and trash, and spam is a label change under
  the same scope.

### PR4 as built (differences from the design above)

- `SENDER_BLOCK_ENABLED` is read together with `MAIL_CLEANUP_ENABLED` and
  `MAIL_SPAM_ACTIONS_ENABLED`: a block moves mail through the action service,
  is undone through `/api/email/actions`, and moves to Spam by default.
  `/me` exposes `user.senderBlock`.
- Routes under `/api/email/senders/blocks`: `GET`, `POST` {scope, value |
  emailId, mode, applyToExisting}, `POST /preview` {value | emailId} (both
  choices with their counts, for the confirm sheet), `DELETE /:id`
  (`?restoreMoved=true`). Addresses travel in bodies only.
- Enforcement point: the shared persist path (`judge/email-firewall.ts`,
  `persistGmailEmail`) runs `enforceSenderBlockOnArrival`
  (`mail/sender-block-enforce.ts`) after the judge settled a NEW row. A
  restored or re-synced row returns earlier and is never enforced.
- Ledger (`mail/sender-block-batch.ts`): arrival moves go to one
  `MailActionBatch` per block, action and UTC day (`source` BLOCK,
  `senderBlockId`, `dayKey`; unique index), never RUNNING, so the drain (which
  claims RUNNING batches only) never runs or recovers it. The item is written
  before the provider call. An undo clears `dayKey` when it starts, so later
  arrivals that day get a fresh batch; a mail that finished moving after the
  undo started is moved to that fresh batch and stays undoable. The
  apply-to-existing run is an ordinary plan + batch (source UI) carrying
  `senderBlockId`, run and recovered by the drain like any other.
- Claim model (after #1896): an arrival move claims its own item, never the
  batch, so concurrent arrivals of one block and day run side by side
  (`runClaimedItem` in `mail/mail-action-apply.ts`; the batch path and
  `assertActionClaim` are unchanged). It shares the drain's sequence: reserve
  `PENDING` → `IN_FLIGHT` (compare-and-set on the item), provider step, then
  one commit transaction that settles `IN_FLIGHT` → `DONE` / `FAILED`
  (compare-and-set again), applies the local projection, and last moves the
  batch's counts by one atomic UPDATE that also sets the status (last, so the
  batch and block rows every arrival shares stay locked only until commit). A
  live run renews the
  item's `updatedAt` every minute. A retry reserves a `FAILED` item and keeps
  its failure code while in flight, which is how a recovery knows the item is
  still counted as a failure.
- Never moved twice: a provider id the ledger already holds (as acted on, or
  as an undo's restored id; both indexed) is left alone.
- A block write takes a per-user transaction lock, so two confirms never leave
  a second SILENT pin and the 500-block cap holds. The block's pin replaces any
  other pin for exactly that address or domain (the sheet says so); unblock
  does not bring the old pin back.
- Left where it is (decided in PR4): starred mail (a star is a direct,
  per-message user act, and the plan selector already leaves starred mail
  out); mail already labelled SPAM or TRASH; and mail whose sender has an
  exact-address pin to a lane other than Silent (the judge gives an exact pin
  precedence over a domain pin; the same precedence decides the move). The
  apply-to-existing run leaves out the same senders.
- Retry (`mail/sender-block-retry.ts`, scheduler tick, at most 25 a tick and
  5 of one user's, oldest users first, starting no item after 20 s since it
  runs inside the scheduler lease; for 24 hours after arrival; each item
  claimed by compare-and-set on status and `updatedAt`, which keeps its
  status): a `FAILED` arrival move (every 15
  minutes) or one still `PENDING` after 15 minutes (its run died before the
  provider call) is moved again, after re-checking that the mail is still in
  Klorn, the block still exists and the mail is not exempt. An item still
  `IN_FLIGHT` after 15 minutes (its run died between the provider call and the
  commit) is never moved again: its outcome is read back with #1896's provider
  check (`mail/mail-action-reconcile.ts`; an IMAP receipt counts from the
  item's creation, since the heartbeat moves `updatedAt`) and recorded `DONE`,
  or `FAILED` `RECOVERY_UNCERTAIN`. This also runs when an undo detached the
  item's batch meanwhile: a move that landed goes to the day's fresh batch and
  stays undoable. UNSUPPORTED (the Klorn mailbox, IMAP with moves off) and
  RECOVERY_UNCERTAIN are final.
- `appliedCount` counts arriving mails a block moved; the apply-to-existing
  run reports its own result and shows in the clean-up list.
- More than 1000 existing mails: the newest 1000 move (`resolveSelector`
  `truncate`); blocking again moves the rest.
- Refused: public mailbox domains, the user's own addresses (sign-in and every
  connected mailbox) and their domains, more than 500 blocks.
- The spam-lane sweep drops mail of blocked senders before it persists, and
  suppresses block-moved ids through the ledger as before.
- Unblock deletes the block and its own pin only (a pin the user wrote over it
  since stays); `restoreMoved` undoes the block's batches in the background.
- Web: Settings → Lanes & rules → Blocked senders (list, mode, moved count,
  unblock with an optional restore). "Block sender…" is a `sheet` entry of
  `mailEntries()` (`mail-cleanup-model.ts`, `CleanupFlags.senderBlock` = /me
  `user.senderBlock` with the clean-up and spam flags): the phone row sheet, the
  desktop row menu and the v2 reader's More list it before Delete, and it opens
  `components/block-sender-sheet.tsx` (mounted in `mail-v2.tsx` and the reader
  page only under that flag). The sheet is the confirmation; the list refetches
  after a block, and the reader goes back to the list when the block moved the
  mail already here.
- Not done: the daily "N moved by your blocks" line — the briefing has no
  existing per-day receipt slot to put it in. Commitment mining and
  attachment analysis still run on a blocked sender's mail before the move.

### PR5 as built (differences from the design above)

- Flags: `LIST_UNSUBSCRIBE_ALL_PROVIDERS` alone turns on the IMAP header fetch and
  the lazy Outlook read (the existing Unsubscribe then works for those accounts).
  The new `/api/email/senders` routes need it **and** `MAIL_CLEANUP_ENABLED`
  (they use the ledger and plans; `/me` `user.unsubscribeActions`); the bulk route
  also `BULK_UNSUBSCRIBE_ENABLED`, which is now cohort-capable.
- Routes: `POST /api/email/senders/unsubscribe/preview` (what the confirmation will
  do: method, mailto recipient and account, archivable count) was added.
- `alsoBlock` (`mail/unsubscribe-also-block.ts`): `POST /api/email/senders/unsubscribe`
  takes `alsoBlock: true` and optionally `blockScope` (`SENDER` by default, or
  `DOMAIN`; `blockScope` without `alsoBlock` is a 400). It needs the block open to
  the user (`senderBlockOpenTo`: SENDER_BLOCK_ENABLED + MAIL_CLEANUP_ENABLED +
  MAIL_SPAM_ACTIONS_ENABLED, cohort-aware); otherwise the whole request is refused
  400 `BLOCK_UNAVAILABLE` before anything is sent (refused, not ignored, so a
  client never believes it blocked). The blocks route's refusals (a public mailbox
  domain as a whole, the user's own address or domain, the 500-block cap, with the
  same fixed sentences, now shared from `sender-block-match.ts`) are checked after
  the target is found and before the unsubscribe, which cannot be undone. The block
  is written last, after the unsubscribe and the archive, through
  `createSenderBlock` (mode Spam, every account, its Silent pin, the per-user lock
  and the cap re-checked under it) with `applyToExisting: false`: the mail already
  here is the archive's to move (or stays, when the user unticked it), so no mail
  is moved twice; the block moves what arrives from now on (proved in
  `sender-block-pg.test.ts`). A sender already blocked keeps that block as it is
  (its mode, and any pin the user wrote over it since): the answer names it and
  nothing is rewritten. A failed unsubscribe blocks nothing; a handed-back
  link still blocks (like the archive). A block write that fails afterwards is
  `block: { status: "FAILED", code }` inside the success answer (`BLOCK_FAILED`,
  or `TOO_MANY_BLOCKS` if the cap was reached meanwhile). The answer's `block` is
  null when it was not asked for. The bulk route takes no `alsoBlock`.
- IMAP: the pair is asked for in the existing `HEADER.FIELDS` fetch item and read
  within the same 8 KB as the other header readers. With the flag on, IMAP mail
  also carries `hasListUnsubscribe` into the judge and commitment mining, like
  Gmail mail always has, and becomes eligible for the separate
  `AUTO_UNSUBSCRIBE_ENABLED` path (off by default, its own caps). Deliberate:
  list mail is list mail whatever the provider.
- Outlook: the reader reads headers only for a mail whose stored text mentions
  unsubscribing (en/ko/zh words), with a 3 s wait; an unsubscribe reads them with
  15 s. "None" is remembered in the process for 6 hours, a failed read for 5
  minutes and only for reads with the same or a shorter timeout. Positive results
  go into the existing columns. Subscriptions lists an Outlook sender only once one
  of its mails was read this way.
- Mailto: sent only to the recipient the preview showed (`confirmedRecipient`); a
  one-click that fails never falls back to an unconfirmed mailto. The preview never
  offers a mailto the account cannot send (generic IMAP, IMAP without
  `IMAP_SEND_ENABLED`, the Klorn mailbox): it shows the link, or `CANNOT_SEND`.
- Caps: the bulk route takes a slot of the existing automatic-unsubscribe caps
  (per user, per target domain, fleet) per POST; the single user-confirmed
  unsubscribe does not, exactly like `POST /api/email/:id/unsubscribe`.
- Ledger: a done unsubscribe is a settled `unsubscribe` batch whose undo window is
  closed from the start; undo answers `NOT_UNDOABLE`. The routes that predate PR5
  write it too, only while `user.unsubscribeActions` is on. A handed-back link is
  not recorded.
- Web: the v2 reader shows Unsubscribe beside the sender (and no longer in More)
  only with `user.unsubscribeActions`. The list's phone row sheet and desktop row
  menu list "Unsubscribe…" (a `sheet` entry of `mailEntries()`,
  `CleanupFlags.unsubscribe`) on list mail only: `GET /api/email` rows carry
  `unsubscribable` (a stored List-Unsubscribe URL or mailto) only while the
  unsubscribe actions are open to the user, so with the flags off the rows are
  byte-identical. An Outlook mail counts once its headers were read lazily; until
  then the reader's header still offers it. The entry opens the same
  `UnsubscribeSheet`, mounted in `mail-v2.tsx` only under that flag; the reader
  never lists Unsubscribe in More (it passes no `unsubscribable`).
- Web "Also block this sender": a switch in `UnsubscribeSheet`, off by default
  (decision 5 offers the block separately), shown only when /me opened both
  (`user.unsubscribeActions` and `user.senderBlock`) and the preview names a
  sender. The body carries `alsoBlock: true` only when it is on, so an unticked
  confirmation sends the same body as before. The block's outcome joins the toast
  (an error toast when it was not saved); on Subscriptions it is its own toast.

### PR6 as built (differences from the design above)

- Flags: the chat tools and `/api/chat/mail-plans` need `CHAT_MAIL_ACTIONS_ENABLED`
  **and** `MAIL_CLEANUP_ENABLED` (both cohort-capable, `chatMailActionsOpenTo`,
  `/me` `user.chatMailActions`). Each kind also needs its own flags: spam / not
  spam `mailSpamActionsOpenTo`, block `senderBlockOpenTo`, unsubscribe
  `unsubscribeActionsOpenTo`. A closed kind is not in the tool's enum, and a plan
  of that kind is not found at confirm. Flags off: no tool is offered, the prompt
  is unchanged, and both routes answer Fastify's default 404.
- Tools (`agentcore/chat-mail-tools.ts`): `propose_mail_action` and
  `undo_last_mail_action` only. No `find_mail`: the existing read tools
  (`list_emails`, `read_email`, `classify_emails`) cover reading, and a proposal's
  card already shows the count, top senders and a sample. The tools are not in
  `ALL_TOOLS`, so the autonomous agent never sees them; the chat engine intercepts
  them like `create_event` (one card per turn) and nothing in their import graph
  moves mail (`chat-engine-mail-actions.test.ts` spies every executing path).
- Targets: exactly one of `current_email` (the mail open in the client, resolved
  for the caller by the route; Telegram has none), `email_ids` (≤100, the
  caller's own, by id or provider id) or `selector` (the PR2 selector fields in
  snake_case; anything else, including `includeStarred`, is dropped, and all five
  lanes together count as no lane filter, so "every lane" is not narrowing).
  Selectors go through `resolveSelector` (a narrowing filter, 1,000 cap, `PUBLIC_DOMAIN`);
  starred mail is never in a chat plan. Mail text can't widen a target: the
  model only chooses among the user's own mail, and the card shows the count and a
  sample before anything runs.
- Plans: a chat plan is a `MailActionPlan` with source `CHAT` (web chat, dock,
  Mac) or `TELEGRAM`, and `conversationId`. No migration: block and unsubscribe
  plans store their parameters in `selector` (server-only fields the route schema
  and the tool parser can't set) and their kind in `action`. The PR2 confirm
  route refuses chat plans (404), the chat route refuses Telegram, UI and Mac plans
  (404), and a Telegram button confirms only Telegram plans.
- Block: proposed for one sender or domain, mode Spam by default, apply to
  existing by default. The block refusals and the 500 cap are checked at propose
  and again before the plan is used; the block is written by the confirm through
  `createSenderBlock` (its PIN only then), and apply-to-existing moves only the
  mails the card pinned that the block still selects. A refused or failed block
  releases the plan (the write is an upsert, so a retry is safe). The outcome says
  when the existing mail is still moving or didn't move.
- Unsubscribe: senders come from list mail in the target (`listMail: true`), at
  most 20 per card (`TOO_MANY_SENDERS` above that), one-click only from the stored
  headers (no request from the model loop). A sender without one-click is listed
  on the card as needing its own confirm in the reader; no one-click at all is
  `NO_ONE_CLICK`. The confirm runs the bulk path (its caps, source CHAT or
  TELEGRAM, archive on by default). It can't be undone; the card says so. A
  failure after the plan was used answers 500 `UNSUBSCRIBE_FAILED` ("some
  requests may have gone out"), and the plan stays used.
- Undo (decision 6): `undo_last_mail_action` answers a Restore card for the
  user's latest batch (any surface) when it is still restorable; the card's one
  button calls the PR2 undo route. No confirm step.
- Confirm route: `POST /api/chat/mail-plans/:id/confirm {idsHash}` and
  `/:id/cancel`, `requireAuth` + cohort gate, 30/min, no entitlement check
  (decision 12: Free users clean up too). The path carries the plan id only.
- Web: `components/mail-action-card.tsx` (model `lib/chat-mail-card.ts`) in the
  chat page and the assistant dock: title with the count, accounts, top senders
  and a sample (or the block / unsubscribe details), the undo note, Confirm (danger
  style for trash, spam, block, unsubscribe) and Cancel at 44px, results in an
  `aria-live` region, an expired state at `expiresAt`. The client sends
  `cards: ["mailAction"]`; the response gains `mailActionDraft` only when there
  is a card, so flag-off answers are unchanged. en / ko / zh `chatMail.*`. The
  card's state is the client's: after a reload a used card still shows Confirm
  until it expires, and pressing it answers "This card was already used" and
  hides the buttons (as do the other refusals a retry can't fix).
- Mac: until PR7 a client that doesn't send `cards` gets one localized line
  appended to the reply (open Klorn on the web to confirm / restore); the stored
  message keeps the plain reply and the card.
- Telegram (`agentcore/telegram-mail-plan.ts`): the card follows the reply as
  plain text (no parse mode, no link preview) with Confirm / Cancel buttons
  `mpl:<planId>:y|n` (42 bytes). A press runs only while `TELEGRAM_CHAT_ENABLED`
  and the chat flags are open to the user, from the chat linked to them, by the
  chat's own user (`from.id === chat.id`, so not from a group), and only that
  user's Telegram plan; it is answered at once, runs after (deduped on the
  callback id), and reports the outcome in the chat. A Telegram button carries no
  hash (64 bytes), so it confirms the plan's own pinned hash. Links and domains in
  sample subjects are broken (`evil[.]example`) so the card never carries a
  sender's link beside the buttons. The undo card is a line pointing to Recently
  cleaned. No Spam button on PUSH notifications
  (decision 13).

### PR7a as built (differences from the design above)

- **Flags**: the Mac reads `user.mailCleanup`, `user.mailSpamActions`,
  `user.senderBlock` and `user.unsubscribeActions` from `/me` and folds them as
  the web does (`MailCleanupFlags`: spam needs clean-up, block needs spam,
  unsubscribe needs clean-up). All off is today's Mac: Done dismisses, no entry,
  menu item or key exists. A new session starts with them off until its own
  `/me` answers.
- **Where**: the reading pane gets a More menu beside Done; list rows get a
  context menu (Archive first); the Message menu gets the same entries as a
  stable list (disabled when the mail on screen cannot take one). Entry order is
  the web's `mailEntries`: Report spam (or Not spam and Keep in Spam for a mail
  in Spam), Unsubscribe…, Block sender…, Delete last.
- **Labels and unsubscribe come from the open mail**: `/api/email/:id` sends
  `labels` and `unsubscribe`; a row that is not open offers Report spam and no
  Unsubscribe… (its method is unknown).
- **Done = archive (decision 8)**: for an `EMAIL` item with `mailCleanup` on,
  the reader's Done, the row's Done, `e` and Message ▸ Done archive through
  `POST /api/email/actions` (`{action, ids: [emailId]}`, one mail per request)
  and read "Archive". Other items, and everything with the flag off, dismiss as
  before. The macOS notification banner's Done still dismisses: an archive from
  a banner would have no visible undo, so changing it is a separate decision.
- **No confirmation for one mail** (the web's `needsConfirm`): the mail is
  hidden at once and comes back if nothing moved or the route refuses; the
  Unsubscribe and Block sheets are their own confirmation.
- **Undo**: the user's last batch only, on the main window's `UndoManager`
  (Edit ▸ Undo <action>, ⌘Z), plus a 6-second notice with Undo. The client
  checks the server's 30-day window first; `POST /api/email/actions/:batchId/undo`
  goes with no body. A batch undoes once; an undo that never reached the server,
  or that it refused as busy (`BATCH_RUNNING`, `UNDO_RUNNING`), rate-limited or
  failed with a 5xx, keeps the batch for another ⌘Z (the Mac has no Recently
  cleaned page to retry from). Undoing Not spam puts the open mail back in Spam.
- **Keys**: ⇧⌘J reports spam (a menu key equivalent; unused in Klorn before,
  and Mail's own Junk chord; ⌘J stays the assistant panel). ⌘⌫ deletes, but
  only from the list's key catcher while focus is on the list: it is never a
  menu key equivalent, because in a text field ⌘⌫ deletes to the start of the
  line. ⌘Z is the standard Edit ▸ Undo; the window's undo stack is shared with
  text editing, so the most recent action undoes first.
- **Unsubscribe sheet**: preview first (`/senders/unsubscribe/preview`), then
  the web's body (`confirmedRecipient` sent as `null` when there is none,
  `alsoBlock` only when ticked and offered). It names the account ("your main
  account" when none) and, for a mailto, the recipient. Also block is offered
  when `unsubscribeActions` and `senderBlock` are on, read raw as the web and
  the server's `senderBlockOpenTo` do (the spam flag is not needed). A link the list
  finishes on its own page opens only over http(s).
- **Block sender sheet**: sender and domain with their counts, the mode
  (Spam / Trash / Archive) and "apply to existing"; a domain the server did not
  offer is never sent. No account is shown (the web shows none).
- **Web-only pages**: Recently cleaned and Blocked senders stay on the web; the
  Mac copy says so.
- **Not in PR7a**: the assistant card for chat plans (PR7b; it would call the
  same `MailCleanupStore`), multi-select bulk actions and the lane "Clean up…"
  (the Mac list has no multi-select).

### PR7b as built (differences from the design above)

- **Gate**: the Mac sends `cards: ["mailAction"]` only while `/me`
  `user.chatMailActions` is true (the server folds `CHAT_MAIL_ACTIONS_ENABLED`
  with `MAIL_CLEANUP_ENABLED`). Off, the chat request body is today's (no
  `cards` key), the server keeps its "confirm in Klorn" line, and no card
  renders: a draft the server still returns, or one in restored history, is
  dropped or hidden and cannot confirm.
- **Decoding**: `mailActionDraft` is read as strictly as the web's
  `readMailActionCard` (plan id 36 hex digits and dashes, `idsHash` 64
  lowercase hex, the six kinds, the arrays); any other shape is no card and the
  reply still shows. Sample rows and the block's booleans read as loosely as on
  the web. History cards come from the stored turn's metadata without costing
  its `turnErrorCode`.
- **Card** (`AssistantThread` → `ChatMailCardView`, dock and section): badge,
  title with the count, accounts, kind details (block: mode, existing or kept,
  the 1,000 cap; unsubscribe: the one-click line, senders with their account,
  also-archive, the count left to confirm one by one; the rest: top three
  senders, three sample subjects, the starred note except Not spam), then the
  undo or can't-undo note. Server text is drawn with `Text(verbatim:)` on one
  line, with bidi overrides and zero-width marks removed; never a link.
- **Buttons**: Confirm (danger style for trash, spam, block and unsubscribe)
  and Cancel; the undo card has Restore (decision 6, as on the web). 44 pt,
  labelled SwiftUI buttons (Tab reaches them with keyboard navigation on), no
  default action, so Return in the composer never confirms. The card is marked
  running on the main actor before the first await, so a double press sends
  once; every button is off while one runs. Past `expiresAt` the expired line
  replaces the buttons (a `TimelineView` redraws at that time).
- **Routes**: all through the PR7a `MailCleanupStore`: confirm with
  `{idsHash}`, cancel with no body, Restore through
  `/api/email/actions/:batchId/undo` with no body.
- **After Confirm**: the list reloads; a mail kind that moved something goes on
  ⌘Z under its PR7a Edit ▸ Undo name, with PR7a's keep-after-failure rules.
  Block and unsubscribe add nothing to ⌘Z (as PR7a's sheets). Restore drops
  that batch from ⌘Z.
- **Outcomes**: the web's lines: still running (202), nothing moved (PR7a's
  failure line, final), the block's existing mail (moved n, moving, not moved,
  none), unsubscribe "n of m". Refusals: the web's final codes (`NOT_FOUND`,
  `UNSUBSCRIBE_FAILED`, `ALREADY_UNDONE`, `NOT_UNDOABLE`, `PLAN_*`, `UNDO_*`)
  remove the buttons; any 404 reads "This card is no longer available."; 401
  ends the session; 403 `ENTITLEMENT_REQUIRED` is the generic line (the routes
  are not Pro-gated); 429 is the rate-limit line; no code, a 5xx or an
  unreadable answer says it may have partly run and points at Recently cleaned,
  and the card can retry. Every outcome is announced to VoiceOver.
- **Strings**: 48 `chatMail.*` keys in en / ko / zh; counts are `%d`; the
  unsubscribe outcome is `%1$d` of `%2$d`.
- **Verification**: 72 self-checks (each kind and the unreadable shapes, the
  refusal table, the flag-off body, confirm / cancel / restore on the stubbed
  server with ⌘Z and the reload, a double press, 401 / 404 / 5xx / 403) and
  offscreen `chat-mail-card-*` shots, light and dark.
- **Not in PR7b**: a card's phase is not stored, so a restored card shows idle
  and a used plan is refused with `PLAN_USED`; after ⌘Z the card keeps its done
  line.

### PR8 as built (differences from the design above)

Founder call (2026-12-08): decide per recommendation. Both options of each item
were open in the PR table; these are the ones taken.

- **Agent `archive_email` / `delete_email`: removed as agent capabilities, not
  wired.** They were names in the risk table and the AUTO prompt only: no tool
  definition (`ALL_TOOLS`), no executor case (`tool-executor.ts` answers
  "Unknown function"). Model-proposed mail actions already have their
  sanctioned path, the chat confirm card (PR6, decision 6), free on every plan
  (decision 12). A PendingAction approve is Pro-gated, so routing these through
  it would have put agent mail cleanup behind the paywall.
  - The AUTO prompt no longer lists them (HIGH lists `delete_event` only). A
    test pins that every tool the AUTO prompt lists is offered in that run.
  - The risk table keeps both as HIGH: `getToolRisk` answers `undefined` for an
    unclassified name, which readers such as the attention mirror show as
    read-only. `agentcore/retired-agent-mail-tools.ts` names the pair; a test
    pins that they, with `record_skill` (executor case, proposed by the skill
    recorder), are the only risk-table names without a tool definition.
  - No new code was needed to stop new proposals: SUGGEST's `propose_action`
    already skips any tool name outside the executable registry ("unknown
    proposal tool", no PendingAction), and since #1879 the loop refuses any
    call to a tool it did not offer, so an AUTO call never reaches the risk
    gate. Tests now prove both for these two names. The skip log keeps the
    proposed name only when it reads as a tool id.
  - Rows written before #1879 (an AUTO call to one became a HIGH-risk
    PendingAction) are left as they are; the firewall's email-id join still
    reads them for display. Approving one used to claim it and dead-letter as a
    500 "Unknown function". The approve route now refuses it before anything is
    claimed or run: 410 `AGENT_MAIL_TOOL_RETIRED`, like a retired receipt-undo
    proposal, and any plan reaches that answer (a FREE user sees why, not a Pro
    wall; the name is read from the caller's own row). The web shows its
    generic approve-failed toast; the card can be dismissed.
- **EmailRule `LABEL` / `ARCHIVE` / `NOTIFY`: hidden, not executed.** Nothing
  ever ran them: `mail/email-reply.ts` reads `AUTO_REPLY` / `DRAFT_REPLY`, the
  judge reads `PIN_TIER`, and no client (web, Mac, CLI) sends the other three.
  Auto-archive from a sender is a sender block in Archive mode (PR4).
  - `POST /api/email/rules` and `PATCH /api/email/rules/:id` accept only
    `PIN_TIER`, `AUTO_REPLY` and `DRAFT_REPLY`; anything else is 400
    `UNSUPPORTED_RULE_ACTION`, whose message points to blocking the sender with
    Archive. An unknown string used to reach Prisma as an invalid enum value.
    No `actionType` (or an empty one) on create still means `AUTO_REPLY`.
  - Stored rows stay (no migration). A PATCH that does not set a new action
    (rename, conditions, `isActive`, or resending the stored action) still
    works, and DELETE is unchanged, so a user can clean them up.
  - The Rules DSL export, the one surface that lists them, says each is not
    run and where the job is done instead (`archive, not run (block the sender
    with Archive instead)`; label: never run; notify: put the sender in lane
    PUSH). DSL comments are English like the rest of the file; no web, Mac or
    CLI string changed.
- **Today "clean up N promotions": deferred.** Today belongs to the design
  session; the lane "Clean up…" sheet (PR3) and chat plans (PR6) cover it
  meanwhile.

## Risks

- **Prompt injection**: the selector is resolved server-side, with narrowing
  rules and caps, and the card shows the count and a sample.
- **Learning pollution**: only user-confirmed blocks write a rank-0 PIN; the
  Blocked senders page shows them.
- **Block latency**: enforced in Klorn after a sync; copy must say so.
- **Wrong-account writes**: every action and undo uses the row's stored
  account.
- **Spam-lane resurrection**: suppression through the ledger (PR2).
- **Bulk cost**: undo re-judging (PR2 reuses the stored lane), Outlook 429
  (resumable batches), more than 100 chunked through the scheduler.
- **One-click is irreversible**; the port is pinned to 443 (PR1).
- **Privacy copy** changes, the scopes do not.
- **Retention**: data-wipe fence and a 30-day purge for the ledger items.
- **Mac lag**: a text notice until PR7a / PR7b ship in a Mac release; the
  existing Mac endpoints are unchanged.
