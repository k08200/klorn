# Klorn mobile v2 — stages 1–4

> App: `apps/mobile` (Capacitor 8 + Vite/React 19, bundled). Written 2026-12-15 and
> kept through delivery. The working copy was in Korean; this is the English
> record of the same plan, its decisions, and how each item was delivered.
> **Status: complete** — see [Completion](#completion). The only open lines are
> store-console applications, which are the founder's to file.

Grounds: competitor teardown (Gmail, Spark, Superhuman, Outlook, Apple Mail,
Shortwave), 2026 platform guidance (iOS 26/27, Android 16, Material 3
Expressive), and a screen-by-screen audit of the app as it was.

## 0. Fixed principles

- Five lanes only — PUSH / MEETING / QUEUE / INFO / SILENT. A lane is a classification, never an action.
- Send, delete and forward never happen from one slip: a confirm step plus an `ActionReceipt` (payload hash).
- New server features ship behind OFF-by-default flags; mobile UI ships with the app version.
- Every screen meets WCAG 2.2 AA: 4.5:1 contrast, 44px targets, reduced motion respected, visible focus.
- Multi-inbox: every mail action uses that mail's own account (`linkedInboxAccountId`).
- The app icon stays the founder's 3D K.

## Stage 1 — Safety and readability

### 1-1. Approval sends are guarded
Was: one tap on Send in Approvals sent at once.
- Send opens a **confirm sheet** (to, subject, full body, sending account) with a large Send.
- **10-second undo** after confirming: nothing reaches the server for 10 s; leaving or backgrounding the app sends at once (Gmail's model); Cancel returns it to Approvals.
- **Edit** opens the composer prefilled; the edited mail goes out through the normal confirm + receipt. The original approval closes as **"edited and sent"** — recorded as "right direction, refined", not as a rejection (server: `POST /api/chat/pending-actions/:id/edited-sent`, feedback signal `EDITED`, no `learnFromRejection`).
- **Non-mail approvals** (create event, archive …) run without a sheet behind a **5-second undo**.

### 1-2. Nothing typed is lost
Was: swipe-down, tapping outside or Back discarded a composer silently.
- Closing with content asks **Keep draft / Delete / Keep writing**; an empty composer just closes.
- Header: Cancel left, Review right (iOS convention).
- Drafts are kept **on this device, encrypted** with the offline-cache key; cleared at sign-out; one new mail plus one reply per mail, 20 at most, 30 days.
- Resume: a dot on the compose button, a "N drafts" row atop Mail, and a reply draft restores inside its mail.

### 1-3. Readability
- Korean wraps between words (`word-break: keep-all`), long addresses and links still break.
- **Smallest text 13px; only the tab bar's labels at 11px.**
- Mail body follows the OS text size, plus pinch: a text mail re-wraps at 80–200% (remembered); a wide (designed) mail zooms as a picture, 100–300%.
- Line height: UI 1.5, **mail body 1.7**.

### 1-4. Quick fixes
- Phone tab badges: Mail = PUSH count, Assistant = pending approvals; 99+; hidden at 0.
- Korean times in 24-hour form (18:20).
- Assistant event-draft card styling, calendar hour column, list bottom inset above the compose button, selection checkbox contrast ≥ 3:1.

## Stage 2 — Convenience
- Reader: a **"reply draft ready"** chip under the subject; Reply opens the composer prefilled.
- Mail list: the large title collapses on scroll, lane tabs stay pinned; 6–7 rows a screen with the reason line visible.
- Search: a round search button at the end of the tab bar (five tabs kept); one search over mail, events, files, people, with recent searches.
- Accounts: an **"All accounts ▾"** chip on the lane-tab row filters to one account (default: all).
- Compose v2, in order: ① reply-all and forward (forward with confirm + receipt) ② Cc/Bcc with address suggestions ③ attachments (device files, photos, Klorn Drive) ④ AI draft for a new mail.
- Attachments: open / save / share natively on Android.
- Calendar: RSVP (accept / tentative / decline), month view, all of today's meetings.

## Stage 3 — Native integration
- Home-screen widget: what needs you now → next meeting → approvals waiting (counts only; nothing sends from a widget).
- **Face ID / fingerprint app lock, on by default** (turning it off needs the biometric).
- Siri / Shortcuts: "anything urgent?", "open approvals" (open screens only; nothing is read aloud or sent).
- App-icon long-press actions: New mail, Approvals, Search.
- Share extension: **"Send with Klorn"** from any app — text, links and files.
- App-icon badge: PUSH + approvals waiting (the tab badges' sum).

## Stage 4 — Large screens and platform finish
- Tab bar "Liquid Glass" finish as a web glass treatment (opaque under Reduce Transparency / Increase Contrast). A native `UITabBar` was decided against.
- Foldables and iPad: sidebar + list + reader; hinge and tabletop postures avoid the fold.
- iPad / Fold keyboard shortcuts and drag-to-lane with a trackpad or mouse.
- Android icon: the same K, drawn larger in the adaptive-icon safe zone.
- Google Play large-screen quality tier and App Store featuring — applications.

## Decisions

| # | Question | Decision |
|---|---|---|
| Q1 | Undo for approval sends | 10 s; leaving the app sends at once |
| Q2 | Editing an approval draft | Edit in the composer, send normally |
| Q2-1 | The original approval after an edit | Closes as "edited and sent" (not a rejection) |
| Q3 | Non-mail approvals | No sheet, 5 s undo |
| Q4 | Closing a composer | Keep draft / Delete / Keep writing |
| Q5 | Where drafts live | This device, encrypted |
| Q5-1 | Resuming | Dot on compose, row atop Mail, reply in its mail |
| Q6 | Smallest text | 13px; tab labels 11px |
| Q7 | Body size | OS setting + pinch, by body kind |
| Q8 | Line height | UI 1.5, mail body 1.7 |
| Q9 | Tab badges | Mail = PUSH, Assistant = approvals |
| Q10 | Korean time | 24-hour, 18:20 |
| Q11 | Where the reply draft shows | Chip at top + Reply button |
| Q12 | List chrome | Collapsing title, pinned lane tabs |
| Q13 | Search | Round button beside the tabs |
| Q14 | Accounts | Filter chip on the lane-tab row |
| Q15 | Widget order | Needs you now → next meeting → approvals |
| Q16 | App lock | On by default |
| — | Compose v2 order | Reply-all/forward → Cc+suggest → attachments → AI draft |
| Q17 | Android icon | Bigger K only |
| — | RSVP | No organizer email (`sendUpdates: none`); not a floor action |
| — | Widgets | Numbers only |
| — | Liquid Glass | Web glass treatment |
| — | Iconography | No diamond/sparkle glyphs; "도우미" renamed "비서" |

## Completion

Verified 2026-12-18 against `main` (ed5b1262; #2020 merged as 7b1b695d with every CI job green, iOS simulator and Android builds included). The full
mobile gate passed on main before the last fix: biome (0 errors) · `tsc` ·
vitest 40 files / 431 tests · build · Playwright 526/526. With #2020: vitest
41 / 436, Playwright 528/528. Screenshots below come from those e2e runs
(final frame of each test) — [evidence sheet](mobile-v2-completion.png).

Verification found two readability regressions (the drag ghost at 12px; plain-text
mail bodies at 1.53 instead of 1.7). Both were fixed in #2020, with a stylesheet
guard (`src/styles/type-floor.test.ts`) and a computed-style e2e
(`e2e/type-floor.spec.ts`) that fail on the old CSS.

| Item | Delivered | Evidence (tests · sheet tile) |
|---|---|---|
| 1-1 Confirm sheet, 10 s undo, send-on-leave | #1944 | `hub-behaviour` "a send asks … waits 10 s", "cancel inside … sends nothing" · tile 1-1 |
| 1-1 Edit → edited-sent | #1944 | `hub-behaviour` "수정 sends … closes the proposal as edited" · tile 1-1 Edit |
| 1-1 Non-mail approvals, 5 s undo | #1944 | `hub-behaviour` "a non-mail approval … 5 s without a confirm sheet" |
| 1-2 Keep / Delete / Keep writing; encrypted device drafts | #1944 | `mail-behaviour` "closing a composer …"; `phase1.test.ts` "compose drafts (this device, encrypted)" · tile 1-2 |
| 1-3 Korean keep-all | #1944 | `src/styles/base.css` rule (`:root:not(:lang(ja)):not(:lang(zh)) body`) |
| 1-3 13px floor, 11px tab labels | #1944, #2020 | `type-floor.test.ts` (every stylesheet), `e2e/type-floor.spec.ts` (ghost 13px) · tile 4 Drag |
| 1-3 OS text size + pinch by body kind | #1944 | `phase1.test.ts` "reader size: OS text size and the pinch" |
| 1-3 UI 1.5 / mail body 1.7 | #1944, #2020 | tokens (body 24/16); `e2e/type-floor.spec.ts` (plain text 1.70), HTML frame `16px/1.7` · tile 1-3 |
| 1-4 Tab badges, 24-hour Korean time | #1944 | `phase1.test.ts` "tab badges", "one 24-hour clock in Korean" · tile 1-4 |
| 2 Reply-draft chip | #1952 | `stage2-behaviour` "the reader … chip leads to Klorn's draft" · tile 2 Reader |
| 2 Collapsing title, pinned lanes | #1952 | `stage2-behaviour` "scrolling … lanes and account chip stay" |
| 2 Search button + unified search | #1952 | `stage2-behaviour` "search finds …", "search … finds an event" · tile 3 Search |
| 2 Account filter chip | #1952 | `mail-behaviour` "the account filter scopes the list to one connected account" · tile 2 Account |
| 2b-1 Cc/Bcc + suggestions, reply-all | #1954, #1956 | `compose-v2` "Cc/Bcc …", "reply-all adds …" · tile 2b-1 |
| 2b-2 Forward with receipt | #1957, #1959 | `compose-v2` "forward: To and … receipt of what was confirmed" · tile 2b-2 |
| 2b-3 Attachments (device), forward originals | #1966, #2012 | `compose-attachments` (7 tests) · tile 2b-3 |
| 2b-3b Attach from Klorn Drive | #2013 | `compose-attachments` "a Klorn-drive file …" · tile 2b-3b |
| 2b-4 AI draft for a new mail | #1971, #1976 | `compose-ai` (6 tests) · tile 2b-4 |
| 2c Attachments open/save/share | #1972 | `reader-attachments` (2 tests) · tile 2c Reader |
| 2c Month view, all of today's meetings | #1972 | `calendar-month` (4 tests) · tile 2c Calendar |
| 2c RSVP | #1974, #1975 | `calendar-rsvp` (5 tests) · tile 2c RSVP |
| 3 Widget (numbers only) | #1987 | `widget` "the widget gets the badge counts and today's meeting times, nothing else" |
| 3 App lock, on by default | #1978 | `app-lock` (5 tests) |
| 3 Siri / Shortcuts | #1982, #1983 | `quick-actions` "Siri's “what's urgent” opens Mail on the PUSH lane" |
| 3 Icon long-press actions | #1980 | `quick-actions` (6 tests) · tile 3 Search |
| 3 Share extension: text, links | #1989 | `share` (3 tests) |
| 3 Share extension: files | #2014 | `share` (+3 tests), `share-intake.test.ts`, `shared-files.test.ts`; iOS simulator + Android debug CI builds · tile 3 Share |
| 3 App-icon badge | #1981 | `app-badge` "the icon number is the sum of the tab badges" |
| 4 Liquid Glass (web glass) | #1995 | merged; reduced-transparency fallback in `layout/shell.css` |
| 4 Fold / iPad layouts, hinge, tabletop | pre-existing | `screens` (30 tests, 8 form factors × light/dark), `size-class.test.ts` · tiles 4 Fold |
| 4 Keyboard shortcuts | #1992 | `shortcuts` (7 tests) · tile 4 Shortcuts |
| 4 Drag to lane | #1993, #2020 | `drag-lane` (4 tests), `e2e/type-floor.spec.ts` · tile 4 Drag |
| 4 Android icon: bigger K | #1944 | xxxhdpi foreground: K spans 41% → 56% of the canvas height (32% → 44% width) |
| Design pass (lane colours, 비서, no diamonds, Pretendard) | #1996 | founder-reviewed twice; `screens` shots |
| 4 Play large-screen tier, App Store featuring | — | **Founder**: store-console applications, not code |

Owed outside code (founder): device tests of share-with-files on iOS and Android
with `COMPOSE_V2_ENABLED=true`; running the Mobile Release workflow; the store
applications above.
