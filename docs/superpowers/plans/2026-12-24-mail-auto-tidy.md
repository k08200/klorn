# Mail auto-tidy, one-tap verification codes, and Naver/iCloud out of beta

Date: 2026-12-24. Status: T1 (shadow) written. Amended the same day after a
check against the code (§3, §4, §9). Owner of the plan: the supervisor
session. Nothing here merges before the Oracle cutover (step 9) is done.

## Decision of 2026-12-23: real moves, no shadow step

The founder dropped the shadow step: auto-tidy moves mail as soon as a user turns
it on. This replaces every "shadow first" step below. What decides now:

- **Goes by itself:** a promotion (§3.1) whose sender sends sales, a service's own
  news, or community and event news. One background model call per sender reads its
  address and up to five subjects, never a body (`mail/auto-tidy-topic.ts`).
- **Asked once per sender:** everything else (investment research, lists of new
  products, careers, articles, an unsure answer), and a clear sender whose mail the
  user opened twice since the switch. "Auto-delete" applies from the next mail on.
- **Stays:** every protection of §3.1, missing facts, and subjects that read like a
  record (payment, order, delivery, booking, account notice). A subject with the
  legal label counts as bulk whatever the facts say.
- **Codes:** 10 minutes after arrival, never Push or Meeting mail or mail from a sender
  the user wrote to or raised, and only when the strict matcher reads one code
  and the facts show no risk and no other transaction.
- **Limits:** mail from before the switch is never touched; 200 moves per user in
  24 hours; three restores in 24 hours turn both switches off; restoring a
  promotion keeps its sender from then on; no mail is moved twice.
- **One ledger batch per mail** (source AUTOMATION), so each restores alone for 30
  days. The general "Recently cleaned" list leaves them out.

`MailTidyShadow` is no longer written. Drop it in a later migration, once no
running release has the old code.

## 0. What the founder asked for

1. The mailbox tidies itself. Pure promotional mail is removed automatically,
   every day, without being asked. A mail that *asks the user to run an ad* or
   proposes a sponsorship is a real request and must stay.
2. Verification-code mail is useless after 5 to 10 minutes, so it is removed
   then.
3. The code can be copied straight from the notification.
4. Naver and iCloud mail are a finished product, not a beta.

## 1. What exists today (read from `origin/main` 8153cbf8)

| Area | Fact | Where |
|---|---|---|
| Marketing detection | `isClearMarketing` = Gmail `CATEGORY_PROMOTIONS` or a subject pattern; it lands in SILENT before the model | `judge/keyword-policy.ts:26`, `judge/poc-judge.ts:953` |
| Facts | `kind: "promotion" \| "newsletter"`, `addressedTo: "bulk"`, `transaction.kind: "code"` | `judge/v3/facts-schema.ts:18` |
| List headers | `listUnsubscribeMailto/Url/OneClick` columns | `prisma/schema.prisma:2051` |
| Clean-up | Plans, batches, items and a ledger; every plan needs a user tap | `mail/mail-action-plan.ts`, `mail/mail-actions.ts:172` |
| Unattended moves | Only a blocked sender's new mail is moved without a tap | `mail/sender-block-enforce.ts:160` |
| Delete | Always a move to Trash, recoverable for 30 days; never permanent | `docs/design/mail-cleanup-actions.md:249` |
| Aging | Resolves old SILENT/QUEUE items in Klorn only; the mailbox is untouched | `judge/attention-aging.ts:166` |
| Codes | `parseVerificationCode` is strict: a code subject and exactly one 4 to 8 digit value | `mail/verification-code.ts:14` |
| Code copy | Mac only: "Copy code", unlock required, clipboard cleared after 45 s. Gmail only, valid 3 minutes | `notify/desktop-verification-codes.ts`, `BannerActions.swift:47` |
| Code in pushes | Never sent: the push says "Verification email" and nothing from the body | `notify/mail-push-content.ts:143` |

Does not exist: a per-user auto-remove setting, an automation source in the
action ledger, any timed removal, code copy outside the Mac or outside Gmail.

## 2. Rules that do not bend

- **Trash, never erase.** Auto-tidy moves mail to the provider's Trash. The
  provider keeps it about 30 days. There is no permanent delete anywhere in
  this plan, so the deterministic floor (`delete_permanent`) is not touched.
- **Every move is recorded and undoable.** Each move goes through the existing
  MailAction ledger with a new source `AUTOMATION` and a reason. Home shows
  "Tidied today: N" with the list and one-tap restore.
- **Certain or nothing.** A mail is tidied only when deterministic evidence
  says so. A model opinion alone never removes mail.
- **Off by default.** Env flag `MAIL_AUTO_TIDY_ENABLED`, then a per-user
  setting. The founder's account first, in shadow.
- **A lane is not an action.** SILENT stays a classification. Tidying is a
  separate, user-enabled rule.
- **The code never travels in a push.** A notification carries an opaque id;
  the code is fetched on tap over an authenticated request, as the Mac does.
- **Multi-inbox.** Every move threads the linked inbox account id.

## 3. Feature A: promotional mail tidies itself

### 3.1 What counts as "pure promotion"

All of these must hold:

1. Bulk evidence: a `List-Unsubscribe` header **or** the Gmail
   `CATEGORY_PROMOTIONS` label **or** a subject that begins with the legal
   marker `(광고)` / `[광고]` (which is also evidence 2; "Re: (광고)" is not it).
2. Marketing evidence: `isClearMarketing`, without its `[알림]` ("notice")
   pattern. Newsletters are *not* included in v1: a sender or subject saying
   newsletter, digest or 뉴스레터 stays. The facts cannot do this alone, because
   a mail Gmail files under Promotions is stored as `kind = promotion` whatever
   the model said.
3. The judged lane is SILENT.
4. None of the protections below applies.

Protections (any one keeps the mail):

- starred, or the user pinned the sender or moved this sender's mail to a
  higher lane (learned rule or manual override);
- the user has ever sent mail to this address, or the mail is in a thread the
  user replied in;
- the sender is a contact with an autonomy grant;
- `transaction` is set (receipt, invoice, shipping, statement, code);
- the mail has an attachment that is not an image;
- the mail was already read, unless Klorn itself marked it read. Klorn marks
  promotions read on arrival (`judge/email-firewall.ts`
  `markPromotionalEmailRead`), so that read is stamped in
  `EmailMessage.autoReadAt` and does not protect. Mail read before the column
  existed counts as read. Once real moves are on for a user, Klorn stops
  marking that user's promotions read, so unread means unopened again;
- the subject is a reply ("Re:", "답장:").

`transaction`, `addressedTo` and `ask` come from the model's facts
(`AttentionFacts`). A mail without valid facts stays in v1. The shadow records
such mail apart (`no_facts`), and mail kept only because it is not addressed as
bulk (`not_bulk`), so both checks can be judged after three days.

Whether an IMAP mail had a `List-Unsubscribe` header is stored for every user in
`EmailMessage.hasListHeader`, apart from the unsubscribe targets, which stay
behind `LIST_UNSUBSCRIBE_ALL_PROVIDERS`: storing targets would also change the
judge's bulk signal and open unsubscribe actions. Outlook does not store it yet:
the delta query would have to ask for `internetMessageHeaders`, which has not
been tried on a real mailbox.

### 3.2 Why ad inquiries are safe

An inquiry asking the user to run an ad comes from a person writing to the
user: no list header, no Promotions label, addressed directly. Rule 1 alone
excludes it. As a second guard, a mail whose facts say `addressedTo` is not
`bulk`, or that asks a question of the user (`ask` present), is never tidied
even if a list header is there. Tests carry both directions: 20 real-shaped
inquiries ("We'd like to advertise on your channel", "스폰서십 제안드립니다")
that must stay, and 20 promotions that must go.

### 3.3 When

- New mail: tidied 60 minutes after arrival if still unread and unprotected.
  The hour lets a wanted mail be opened first.
- Existing backlog: never automatic. A one-time clean-up card offers it
  ("1,240 promotions older than 7 days") and the user confirms, through the
  existing plan flow.
- Cap: 200 moves per user per day; beyond that the rest waits and Home says so.

### 3.4 Rollout

1. Shadow for 3 days on the founder's account: log what would be tidied, move
   nothing. Review the list by hand for false positives.
2. If the false-positive count is 0, enable moves for the founder.
3. Setting visible to everyone, default off, with the plain sentence
   "Move promotional mail to Trash automatically. You can restore it for 30
   days."

## 4. Feature B: verification codes leave after 10 minutes

- A mail is a code mail only when `parseVerificationCode` returns a code
  (strict). The facts cannot decide it: `transaction` is never a certain field.
- It is moved to Trash 10 minutes after it was received, read or unread.
  The user said 5 to 10; 10 is the named constant `CODE_MAIL_TTL_MS`.
- Protections: starred mail stays. A mail with more than one distinct code or
  with a link-only sign-in stays (it is not a code mail by the strict rule).
- Same ledger, same "Tidied today" list, same restore.
- Same flag and a separate per-user switch, default off.

## 5. Feature C: copy the code from the notification

| Surface | Today | Change |
|---|---|---|
| Mac | "Copy code" action | none; extend to Outlook and IMAP boxes |
| Windows | Later / Done | add "Copy code" (Tauri banner action, clipboard cleared after 45 s) |
| Web | Reply / Later | add "Copy code": the action opens a small signed-in page that shows the code and copies it on one click (a service worker cannot write the clipboard) |
| iOS | Send, Reply, Later, Not urgent, Done | add a `CODE` category with "Copy code" (foreground action, pasteboard with a 60 s expiry) |
| Android | Later, Not urgent, Done | add "Copy code" (marks the clip as sensitive) |

Server: `desktop-verification-codes` becomes provider-neutral (Gmail,
Outlook, IMAP), valid for the same 10 minutes as the mail, and the code is
kept readable for that window even after the mail is tidied (read from the
stored row before the move, held in memory-safe storage keyed by an opaque
id, gone at expiry). `NotificationPresentation` gains `kind: "code"` and a
`codeRef` (opaque id), never the code.

The notification gate stays `email_urgent`, and a codes-only preference is
added so a user who silences urgent mail can still get codes.

## 6. Feature D: Naver and iCloud are a product

The label is gone (#2072). "Not beta" is true when every line is WORKS in
production on a real Naver box and a real iCloud box:

| # | Item | Fix |
|---|---|---|
| 1 | Connect succeeds first time, with full steps and plain errors | #2076 (merged) |
| 2 | Poll is cheap and correct | #2084 |
| 3 | Sync button polls IMAP | #2078 |
| 4 | Summaries without a Google account | #2078 |
| 5 | Read and star report a refusal | #2079 |
| 6 | Archive and Trash by the server's own folder | #2079 |
| 7 | "Customers to reply" includes IMAP mail | #2081 |
| 8 | Send, reply and forward proven | founder's self-test |
| 9 | Auto-tidy and code copy work on IMAP | this plan |
| 10 | Send receipts on | flag after the move |

Exit check: the self-test passes all steps on both boxes, and 7 days of
production logs show no IMAP error line other than network timeouts.

## 7. Work split

| PR | Scope | Owner | Files |
|---|---|---|---|
| T1 | Ledger source `AUTOMATION`, settings columns, flag, shadow logger, the promotion rule with its 40 fixtures | 불편함 | `mail/auto-tidy.ts` (new), `mail/mail-action-ledger.ts`, `config.ts`, `prisma` migration, `automation-scheduler.ts` (one step) |
| T2 | Code-mail TTL move | 불편함 | `mail/auto-tidy.ts`, `mail/verification-code.ts` |
| T3 | Provider-neutral code refs, 10-minute window, contract `kind: "code"` | 불편함 | `notify/desktop-verification-codes.ts`, `routes/notifications.ts`, `packages/contract/src/push.ts` |
| T4 | Web: settings switches, "Tidied today" with restore, code page, service-worker action | 불편함 | `packages/web/src/app/settings/**`, `today/**`, `public/sw.js`, locales |
| T5 | Windows "Copy code" | 사이드바 UI 개선 (owns the Windows shell) | `apps/desktop-win/src-tauri/src/banner.rs` |
| T6 | iOS and Android "Copy code" | Klorn 모바일 | `AppDelegate.swift`, `KlornMessagingService.java` |
| T7 | Mac: codes from Outlook and IMAP | 사이드바 UI 개선 | `apps/desktop-mac/**` |

Order: T1 (shadow only) → T3 → T2 → T4 → T5, T6, T7. Each PR: full gate, AA
checks on new UI, three locales, no auto-merge.

## 8. Tests that must exist

- 20 ad or sponsorship inquiries stay; 20 promotions go; a receipt, an
  invoice, a starred promotion, a promotion from a sender the user wrote to,
  and a newsletter all stay.
- A promotion read within the hour stays.
- A code mail is moved at 10 minutes, not at 9; a starred code mail stays.
- The code is readable by its ref until expiry after the mail is moved, and
  not after.
- No push payload contains the code (assert on the built payload for web,
  APNs and FCM).
- Restore puts the mail back in the inbox on Gmail, Outlook and IMAP fakes.
- The daily cap stops at 200 and reports the remainder.
- Flag off: no step runs, no column is read.

## 9. Open risks, decided

- **Lock-screen exposure of codes.** Decided: never in the payload; copy needs
  a tap and, on the Mac, an unlock.
- **A wanted promotion is removed.** Decided: one-hour delay, unread only,
  Trash for 30 days, daily list with restore, shadow first.
- **IMAP Trash folder unknown.** Decided: #2079's live folder lookup; if the
  folder is ambiguous nothing moves and the setting says why.
- **Gmail trash deletes the local row.** Decided: the ledger item keeps the
  sender's address and name, the subject, the reason and the provider id, which
  is what restore and the list need. No body, no snippet. They go with the item
  after 30 days.
