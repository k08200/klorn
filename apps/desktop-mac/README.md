# Klorn — native macOS app

A **real native macOS client** of the Klorn firewall (SwiftUI), not a webview
wrapper. It is a **standard Mac app**: one main window and a Dock icon, and
**PUSH mail is announced with macOS notification banners** (top-right of the
screen). Lanes only classify; a banner is informational and acts on nothing.

> **Founder decision 2026-10-15 (LOCKED):** the top-bar pill and the expanded
> panel are removed. This supersedes FD-5 "the pill stays" and the older
> Cmd+Tab compromise (`.accessory` while collapsed). Never reintroduce a
> pill, a floating bar, a floating card or any always-on-top surface. The
> meeting-prep card went in the same change: meetings are banners too.

This replaces the old Electron `packages/desktop` shell. It's a Swift Package
(text-based, reproducible, diffable) rather than an `.xcodeproj` — a deliberate
deviation from the repo's "TypeScript only" lock, chosen for a genuinely native
app (the classification engine in `@klorn/api` stays the moat, served to every surface via the API).

## What it looks like

- **Main window** — Home · Mail · Calendar · Assistant (Files when the
  server has a drive) with the connected accounts in the sidebar. See
  *Standard main window* below.
- **Dock icon, always** — the activation policy is always `.regular`
  (`AppRules.activationPolicy`), so Klorn is in the Dock and Cmd+Tab whether
  or not a window is open.
- **PUSH banners** — each new PUSH-lane mail posts one macOS banner with the
  sender and the subject only (no body text). Clicking it opens the main
  window on that mail. See *PUSH notifications*.
- **Closing the window keeps Klorn running** (⌘W or the red button): the
  poll loop and the banners keep working. ⌘Q quits.

## Run

The app talks to the Klorn API. Point it at local dev or prod:

```bash
cd apps/desktop-mac

# against local dev (api on :3001 — the default)
swift run KlornMac

# against prod (the API host — NOT app.klorn.ai, which only serves the web UI)
KLORN_API_URL=https://api.klorn.ai swift run KlornMac
```

On launch the onboarding window (signed out) or the main window (signed in)
opens. Choose **Sign in with Google**: the OS browser handles OAuth (the server's desktop
nonce-poll flow), one consent also connects Gmail/Calendar, and the app stores
the JWT in the **Keychain**. The firewall then loads.

### First launch and the not-ready states

A launch with no account opens a small **onboarding window** instead of a
logged-out main window: the logo, one sentence, the
sign-in buttons the server offers (Google always; Apple and Naver when
enabled), the five lanes with what each means, and what Klorn does with the
mail it reads. Signing in closes it and opens the main window, where the lane
guide and the mailbox question follow as before. A launch with a token opens
the main window (`AppRules.launchAction`).

**Launch at login (decision).** A login launch must not steal focus, so it
opens no window — unless the main window was open when Klorn last quit
(`klorn.mainWindowOpenAtQuit`, written at quit), in which case the window
comes back ordered front *without* activating Klorn. A signed-out login
launch opens nothing (the Dock icon is there; clicking it shows onboarding).
A login launch is recognised from the launch Apple event
(`keyAELaunchedAsLogInItem`, `AppRules.isLoginLaunch`). Not yet verified on
a packaged build with `SMAppService` — see the PR's manual checklist.

The main window maps the model to one `SurfaceState`:

| State | Shows |
|-------|-------|
| signed out | "Sign in to Klorn", the sign-in buttons |
| signing in | "Finish signing in", *Start over* |
| loading | the "sorting every message into its lane" skeleton, and only here |
| offline (this Mac has no network, nothing loaded) | "You're offline", *Try again* |
| failed (a server error, a timeout, a TLS failure; nothing loaded) | "Couldn't load your mail", the reason, *Try again* |
| ready | the mail |

Loaded mail whose refresh is failing stays on screen under a banner
("You're offline. This is the mail from the last sync." or "Klorn couldn't
refresh…") with *Try again* (one load at a time).

"Offline" is decided from the `URLError` code the API client now carries:
not connected, connection lost, host not found, DNS failure, data not
allowed, roaming off. A cancelled request is no error; everything else is
"Klorn can't reach its server". A failed action on one mail (pin, unpin,
dismiss, snooze) shows a short notice of its own and never raises the
refresh banner: a row in the main window. A first load
that was cancelled is retried once, then shows the failed state.

Results belong to the session that asked for them. The model counts its
sessions (`sessionGeneration`, bumped by sign-out and by every sign-in), and
every continuation checks `isCurrent(session)` after each `await`: a response
that lands after the account changed writes nothing, raises no error and
signs nobody out. New async code in `AppModel` follows the same shape, with
`catch _ where !isCurrent(session)` ahead of any 401 handler (the self-check
pins it). Signing out also stops the poll and the socket and clears
everything fetched for the account (`AppModel.accountFields()` is the one
list both the reset and the self-check walk).

A 401 ends a session only when there is one (`sessionRejected`): while
signed out or signing in it ends nothing, so it cannot discard a sign-in in
flight. The poll loop starts with the session, so a sign-in whose first load
fails recovers on the next tick.

Delivered OS banners are taken down with the session (`onSessionEnded`), and
sign-out clears the PUSH and meeting ledgers (see below). Reply, snooze and
drafts are refused for a session stamp that has ended, before any request.

### PUSH notifications

`AppModel.reconcilePush` → `onNewPush` → `PushAlerter` → `PushNotifying`
(`SystemPushNotifier` in the app, a fake in the self-check), all in
`Notifications.swift`. A model built with an injected token store (every
self-check model) gets `NoPushNotifier`, which answers `.unavailable` as an
unbundled `swift run` does: the harness gives the same result through the
packaged Klorn.app, and never reads, prompts or clears the real notification
center of the Mac it runs on.

- **Dedupe across launches.** `PushLedger` records every announced (or
  baselined) PUSH id per account (JWT subject), persisted in UserDefaults
  (`klorn.push.ledger`, newest 2000 ids). A relaunch never repeats a banner,
  and PUSH mail that arrived while Klorn was quit *is* announced.
- **No banners for old mail.** The first sync for an account is a silent
  baseline; another account's ledger is never reused; sign-out clears it.
- **Burst cap.** At most 5 banners per sync, and nothing dropped: past 5
  new mails, the first 4 post on their own and ONE "+N more need you"
  summary (senders only) covers the rest; a tap opens Today
  (`BannerBatch`). VoiceOver hears every mail.
- **Content.** Title = sender display name, body = subject. No snippet, no
  body text, no action buttons. Clicking routes through
  `WindowRouter.handleNotificationTap`: the main window opens on that mail
  in Mail, or just opens if the mail has left the queue.
- **Preferences.** Settings ▸ Notifications ▸ *Show macOS banners on this
  Mac* (ON by default) and the existing *Urgent mail* interrupt category
  both gate banners. VoiceOver hears an announcement either way.
- **Every inbox.** Banners come from the all-inbox PUSH lane whatever the
  list is scoped to: with one inbox selected, a sync makes one extra
  unscoped read (the firewall endpoint has no lane filter), cached as the
  "All" snapshot and dropped if the session ended (`PushBannerSource`).
- **Cold-launch tap.** A banner tapped before the first sync opens the
  window at once and the mail as soon as the queue loads
  (`pendingRevealItemID`).
- **Permission.** Asked at the first sync of a session whenever macOS has no
  answer yet (`.notDetermined`), whatever the launch mode — a Mac that only
  ever starts Klorn at login is asked too — and never again once the user
  allowed or denied (`NotificationPermissionRules`). The "Open at login"
  question still waits for a window the user opened. If macOS denied it,
  Settings ▸ Notifications shows a one-line hint with *Open System Settings*.
- **Server gate, fail closed.** Right before a banner, the Mac reads
  `GET /api/notifications/alert-state` (quiet hours, category opt-outs;
  `ServerAlertGate`). With no answer within 4 s (network or server error,
  timeout) nothing rings: new PUSH mail is held and comes back on the next
  pass the server answers — its own banner, or ONE "N urgent emails need
  you" summary (`HeldBanners`); new MEETING-lane mail is offered again on
  the next pass; a meeting reminder is offered again each tick until the
  meeting starts. The same applies while macOS's permission prompt is
  unanswered (a banner posted then is refused). The mail is in Today and
  Mail meanwhile. A server without the endpoint (404) gates nothing.
- **VoiceOver does not wait for macOS.** When only macOS holds a banner back
  (the server allows, its prompt is unanswered;
  `ServerAlertGate.waitsForMacOSOnly`), VoiceOver hears the mail or meeting
  at once, each once per wait (`PermissionWaitVoiceOver`), and the banner
  keeps waiting; with the banner, once macOS answers, it is heard again.
  Quiet hours and no answer from the server keep VoiceOver quiet, as before.
- **Receipts.** The Mac tells the server what became of a banner
  (`POST /api/notifications/desktop/receipts`, `NotificationReceipts.swift`):
  `shown` when macOS accepted it (the `add` completion with no error),
  `clicked` when the user opened it (the default action). A mail banner
  reports as `attention_item`, a meeting-soon banner as `calendar_event`;
  the held and "+N more" summaries stand for several mails and report
  nothing. No action buttons, so no `actioned`. Fire-and-forget: one request
  at a time, at most 30 a minute (the server allows 60 per user), a network
  error or 5xx retried after 2 s and 10 s and then dropped, a 4xx never
  retried, a 429 pauses the queue a minute.
- **Dock badge.** Today's "Needs you now" PUSH mail (72 h window) that is
  still unread — the server's read flag minus mail opened on this Mac
  (`TodayRules.dockBadgeCount`). Quiet hours never hide it; Settings ▸
  General ▸ Dock ▸ *Show Needs-you-now count* does.
- **Time Sensitive (Focus).** A banner about one PUSH- or MEETING-lane
  mail posts at `interruptionLevel = .timeSensitive`
  (`BannerInterruption.forLane`), so it gets through a Focus mode or the
  scheduled Summary when the user lets Klorn's Time Sensitive notifications
  through. The "+N more", held, while-closed and delayed summaries, and
  meeting reminders, keep the default (active) level. The level needs the
  restricted `com.apple.developer.usernotifications.time-sensitive`
  entitlement, which only the Developer ID release claims, authorized by the
  provisioning profile embedded at `Klorn.app/Contents/embedded.provisionprofile`
  (Apple TN3125: claimed without a matching profile, the app does not launch).
  The app reads its own signature once (`TimeSensitiveEntitlement`, SecTask);
  a build without the entitlement (`swift run`, ad-hoc, a release without the
  profile) posts every banner at the default level instead of asking macOS
  for one it may not grant. See *Time Sensitive provisioning* below.
- The ledger is written only when it changed.
- An unbundled `swift run` has no notification center: banners are logged
  and skipped.

### Meeting banners

The floating meeting-prep card is gone (no floating Klorn surfaces). When a
timed event enters its 10-minute lead window (`meetingAlertPlan`), one banner
goes through the same `PushNotifying` seam: title = meeting title · start
time, body = "Starts in N min." — no description, location, link or mail
content. Each event id is announced once per account across launches
(`PushLedger` under `klorn.meeting.ledger`). The same banner switch and the
*Meetings* interrupt category gate it. Clicking opens the main window on
Calendar, where the event and its join link are.

The only windows Klorn creates are the main window (and its sheets),
onboarding and compose; Settings is the SwiftUI scene. The self-check scans
the sources for any other window, `NSPanel`, floating level or all-Spaces
overlay.

### Enter on a sign-in code

While the server's `CODE_ENTER` is open to the user, a code banner has
**Enter** before Copy code (`EnterCode.swift` decides, `EnterTyping.swift`
types). The banner is posted at once with Copy code; the app then asks
`GET …/desktop-verification-codes/<emailId>/enter` and adds Enter without a
sound. A 404 leaves Copy code alone. The button runs in the
background, so the app in front keeps the focus and is the target:

- its page's host equals one the server named, over https: Klorn types the
  code, reading each digit back from the field before the next;
- another host under the sender's domain, http, a native app, or a sender that
  proves no site: the banner asks first, and the next click agrees to that page
  in that window only;
- any other site: nothing is typed, copied or fetched. The banner names both
  and offers Copy code, and the server counts it without a name;
- a browser page without a readable address: the same, without a count;
- a search, password or multi-line field: nothing is typed, and the banner
  offers Copy code;
- no text field: the banner offers Enter and Copy code again;
- the typing stops: the code is copied as Copy code does and the banner says to
  paste it, after clearing the field if digits were in;
- the focus moves midway to another window of the same app or another field of
  the page: the typing ends. One digit may have gone there, so the banner says to
  check, and offers Copy code;
- all is typed, but the page's fields do not show the whole code, or show it in
  one of several boxes: the banner says so and offers Copy code. "Entered" is
  said only when they show it.

One code is typed at a time: from a click on another banner on, the older one
types nothing more, and its own banner says so and offers Copy code. Safari can
name no focused element although a field has the cursor: then the page in its
focused window is searched for the one element that says so, and it is asked
again before every digit. Only a window, page, frame or plain group around it
may say so too; anything else that does, or a page too large or too slow to
search, means no field. While a Japanese, Chinese or Vietnamese input method is
on, the code is copied instead: it could keep or change the digits.

The server is asked again on every click, so closing `CODE_ENTER` also stops
the banners already shown.

Typing needs macOS's **Accessibility** permission. macOS's prompt for it is
raised by the first Enter click, once, never at launch; until it is given,
the banner says where to allow Klorn and offers Copy code. The page's address is
compared on this Mac and sent nowhere. Klorn never presses Return.
`scripts/enter-live-check.sh` types made-up digits into Chrome and Safari,
also while another window comes to the front (`desktop-enter.yml`).

### Keyboard

- **`⌥⌘K`** (Option-Command-K) — from anywhere: raise and focus the main
  window; if it is already frontmost, hide Klorn (`NSApp.hide`). It's a
  Carbon global hotkey, so it needs **no Accessibility permission**.
- **`⌘,`** — the Settings window (also the sidebar's *Settings* button).
  Tabs: General, Accounts, Notifications, Assistant, Privacy (M4). General
  is a grouped Form (Startup, Appearance — theme and language —, Dock,
  Updates, Keyboard, Support, About); the window is titled after the pane
  and sized to it, scrolling past `SettingsMetrics.maxHeight`.
  Accounts holds sign out, *Reconnect Google account…*, *Add account*,
  today's AI usage meter, the company domains and the triage priorities.
  General holds launch at login, theme and language, the Dock badge,
  updates, *App & support* (email support; Option-click for Restart and
  connection status), the shortcut and About.
- **`⌘J`** — View ▸ Show/Hide Assistant: the trailing assistant panel (M3),
  also the main window's *Assistant* toolbar button.

### Standard main window

The main window is a standard titled window (traffic lights, resizable,
frame remembered across relaunch); productization plan, macOS M2–M8, and
since 2026-10-15 Klorn's only main surface. Every "show me Klorn" entry point
(launch, Dock click / Finder reopen, ⌥⌘K, a banner click, the app menus)
goes through `WindowRouter` and opens or raises it. Closing it (⌘W or the
red button) keeps Klorn running. The composer is always its own window.

The window's content is the five-item navigation (M4b), not the bar's full
view: a sidebar with **Today · Mail · Calendar · Assistant** (Files joins
when a drive source exists), the connected accounts with a health dot, and
Settings at the foot.

- **Today** — mail by lane across the accounts (Push and Meeting expanded,
  Queue as a count plus its top five, Info as a count, Silent never), today's
  calendar, the briefing line and the approvals waiting. A row opens in Mail.
- **Mail** — the existing list and reader. Lanes are the primary filter
  (Push · Meeting · Queue (default) · Info · All; Silent only through
  *Show silenced* in the filter menu); folders and labels are sidebar facets.
- **Calendar** — the existing calendar at full width; team availability
  beside it while the server grants team mode.
- **Assistant** — the thread, with Approvals (the proposals list),
  Commitments and the Briefing beside it.

It is a custom two-column split, not `NavigationSplitView`: the window is an
AppKit `NSWindow` that owns its frame and restoration, the mail list keys
depend on the window's first responder, and the offscreen renderer cannot
draw AppKit-backed containers.

With the main window on, the composer and the modal cards are native too
(M5):

- **Compose** (`⌘N`, the Compose buttons, opening a draft) is its own
  window: titled, resizable, frame remembered. It covers nothing, so mail
  stays readable and every menu and list key keeps working behind it.
  `⌘N` on an open composer brings it forward. There is still one draft,
  owned by the model. Closing the window (`⌘W`, the red button) keeps the
  draft; *Discard Draft* clears it, asking first when there is something
  to lose; `⌘⏎` sends; the window will not close mid-send. Signing out, or
  switching the main window off, closes it. While it is open Klorn stays a regular app, like the main
  window. Message commands never act while the compose window is key.
- **The lane guide, the event editor and the connect-time question** are
  sheets on the main window (`NSWindow.beginSheet`), one at a time in the
  old overlays' order. A sheet blocks the list keys and every menu command
  exactly as the overlay did, and only while it is attached: a sheet asked
  for with the main window closed waits for the window and blocks nothing.

Signing out discards the compose draft (and forgets the Gmail draft it was
editing) in both modes, so the next account never inherits it.

Not in the composer because the model and `POST /api/email/send` carry only
to / subject / body: Cc, Bcc, attachments, recipient autocomplete, choosing
the sending account, and more than one draft at a time.

The main window wears the design system (M7): the six type roles, three
radii (6 / 10 / 16), the 4pt spacing grid and `Theme` colors only. A
self-check source guard holds the main window's own files at zero raw
style literals. Every view has one style, the main window's: the bar,
legacy and overlay variants went with the pill and the panel, and a
self-check type scan fails if one comes back.

- **One badge per row.** A mail row shows sender, subject, snippet and
  time, plus the lane chip on mixed-lane lists (All, a label, search). The
  category, the relationship ("Replied ×3"), the reply state and
  why-this-lane are in the reader header, as plain words beside the lane
  chip. Search rows also show the unread dot and, with two or more
  accounts, the account's monogram; firewall rows carry neither fact.
- **Lane chip.** 12pt on a 13% wash with a dedicated chip ink per lane,
  pinned at 4.5:1 or better on the canvas, a panel, a raised card, a
  hovered row and a selected row, in both appearances.
- **Calendar.** The month's weeks share the window's height.
- **Title bar.** Transparent over full-size content: the canvas and the
  sidebar's rule run to the top and the traffic lights sit over the
  sidebar. The shell stays inside the safe area.

App menus (Klorn is always a regular app, so they are there whenever it is frontmost):

| Menu | Item | Key |
|------|------|-----|
| File | New Email | `⌘N` |
| Edit | Search Mail | `⌘F` |
| Message | Reply with AI · Dismiss | `⌘R` · — |
| Message › Move to Lane | PUSH / MEETING / QUEUE / INFO / SILENT | `⌃⌘1`–`⌃⌘5` |
| Go | Today · Mail · Calendar · Assistant · Approvals | `⌘1`–`⌘5` |
| Go | Commitments · Waiting on · Sent · Drafts · Archived · Teams (when granted) | — |

Signed in, Find, Go and the sections are always enabled: they open the main
window first if it is closed.

In the main window the reading pane exists only in Mail, so the Message
items are off in Today, Calendar and Assistant, and leaving Mail drops the
open mail's selection.

Lane moves use `⌃⌘`, not bare digits: the reading pane binds bare `1`/`2`/`3`
to its quick replies, and `⌃1`–`⌃5` are macOS's "Switch to Desktop N".
Items disable when signed out or under a modal. Message items also need the
main window to be key (not Settings) and a selected message. While an inline
reply is open, Reply, Dismiss, Move to Lane, Go, and a mode-switching Search
stay disabled so the draft can't be lost. File ▸ New Email is the only `⌘N`.

Mail list keys (the main window's list in Inbox, a lane or a label):

| Key | Action |
|-----|--------|
| `↑` / `↓`, `j` / `k` | Move the selection (opens the message like a click, scrolls it into view) |
| `Return` / `o` | Put the keyboard in the reading pane: arrows, Space and Page Up/Down scroll the message |
| `Esc` | Back to the list (from the reading pane or the search field) |
| `e` | Dismiss the selected message, then select the next one |
| `r` | Reply with AI (same as `⌘R`) |
| `/` | Search mail (same as `⌘F`) |
| `⌃⌘1`–`⌃⌘5` | Move to lane (the Message menu above) |

Bare keys never fire while a text field or editor has focus (search, inline
reply, compose, assistant), under a modal, or when the mail surface is not
the key window. `e` and `r` follow the Message menu's rules, and the
selection does not move while an inline reply is open. They also stand
down while a control holds keyboard focus (Tab / Full Keyboard Access on a
button, segmented control or popup): Return, Space and the arrows stay that
control's. In the reading pane only `Esc` is taken, so `r` there is `⌘R`;
bare `1`/`2`/`3` stay the quick replies. Known limit: with the caret in a
form field inside an email, `Esc` still returns to the list (the page's
editing state can't be read synchronously); letters typed there are never
taken, and an input method mid-composition keeps every key, `Esc` included.
The reading-pane zone is per window. On a non-Latin input source (Korean) the keys go by position. There
is no `z`/`⌘Z`: dismiss and lane moves have no undo path yet. The search
field no longer takes the keyboard when the full view first opens (it would
swallow every list key); `/` or `⌘F` puts it there.

### Native chrome and Design System v3 (redesign 2026-12, behind `shellV3`)

"Content is Klorn, chrome is the OS" (`docs/design/redesign-2026-12/`,
platform-design-system.md §8.2, README F4). With the server's `user.shellV3`
on (SHELL_V3, off by default) the main window wears the native chrome:

- the macOS **sidebar material** (`NSVisualEffectView`, `.sidebar`,
  behind-window blending) instead of the espresso / account-tinted gradient,
  and an opaque Klorn canvas beside it with one hairline between — no
  floating content card;
- a **unified toolbar** (`.unified`, the taller title bar + toolbar);
- the sidebar's sections are **Today · Mail · Calendar** (Files with a drive
  source); the Assistant is the ⌘J panel and the toolbar button, its Go-menu
  destinations stay;
- Mail's **category axis** (the label facets) leaves the sidebar; a label the
  user is on stays until they leave it.

Accessibility: **Reduce transparency** swaps the material for an opaque,
hue-free ground (`Theme.sidebarOpaque`); **Increase contrast** steps the
hairlines up (control edge .14 → .24, rule .08 → .14) through the
high-contrast appearances, and outlines the selected sidebar row. Every ink
on the sidebar is measured on the opaque ground, a hovered and a selected row
(≥4.5:1 text, ≥3:1 icons) by the self-check.

To try it before the server flag is on:

```bash
defaults write <bundle id> klorn.nativeChrome -bool YES   # NO forces it off
defaults delete <bundle id> klorn.nativeChrome            # back to the server flag
```

The tokens (`Shared/DesignTokensV3.swift`) add v3's overlays (`hover`,
`pressed`, `selected`, `scrim`), the density table (the Mac is `compact`),
the Increase Contrast hairlines and the 11pt type floor; the dark lane chip
inks now equal the web's (M-f) and the 10pt `micro` step is retired. Checked
by `SelfCheckDesignV3.swift`. The calendar's 8/9pt glyphs
(`Calendar/CalendarScreen.swift`, `Calendar/EventRows.swift`) belong to the
calendar track.

### Row actions (on each PUSH item)

| Action | What it does |
|--------|--------------|
| **Open** | Opens that item in the web inbox (`item.href`, else `app.klorn.ai`). |
| **Snooze** (🌙) | Snoozes it to **9am tomorrow** (`POST /api/inbox/firewall/:id/snooze`); the server resurfaces it when the time passes. |
| **Dismiss** (✕) | Clears it from the queue (`POST /api/inbox/firewall/:id/dismiss`, status → DISMISSED). Leaves the email in Gmail — this is an attention action, not archiving. |

> **Reply** lives in the web app (via **Open**), on purpose: a compose field would
> need keyboard focus, which would break the bar's never-steal-focus promise.

## Real-time

New PUSH surfaces immediately, not on the next poll: the app connects to the API's
existing WebSocket hub (`wss://<api>/ws?type=desktop`, JWT offered via the
`klorn-ws-v1` Sec-WebSocket-Protocol subprotocol — never in the URL, so the
credential stays out of access logs) and refetches the firewall on a server
`notification`/`sync` event. A 60s poll stays as a backstop (reconnect gaps,
keep-warm). The connection forces TLS for any remote host so the token never
crosses plaintext.

## Notifications & the .app bundle

For each genuinely new PUSH the app can post an **OS notification** as a fallback
(e.g. when the bar isn't on your current Space). The first load is a silent
baseline, so an existing inbox doesn't spam you.

OS notifications need a bundle identifier, which an unbundled `swift run` lacks
(they're skipped cleanly there — the bar itself still works). Package a real,
double-clickable `Klorn.app` to get them:

```bash
scripts/make-app.sh                 # release build → Klorn.app, prod API baked in
open Klorn.app                      # or double-click in Finder
```

The prod API URL is written into `Info.plist` (`KlornAPIURL`), so a plain
double-click points at prod; `KLORN_API_URL` still overrides it. The bundle is
ad-hoc signed so macOS shows the notification-permission prompt. (A
*distributable* signed/notarized `.app` still needs full Xcode + a Developer ID.)

## Releasing (downloadable build)

`.github/workflows/desktop-release.yml` builds `Klorn.app` on a macOS runner and
publishes it as a **GitHub Release** asset. Cut one by pushing a tag:

```bash
git tag desktop-v0.1.0 && git push origin desktop-v0.1.0
```

The workflow runs with or without signing:

- **Ad-hoc** (no secrets, current state) — still publishes, but the build is
  ad-hoc signed, so a web download is quarantined and macOS shows
  **"Klorn.app is damaged."** Users must clear it once:
  `xattr -dr com.apple.quarantine /Applications/Klorn.app`. The release notes say so.
- **Notarized** (recommended for a public download) — with the six secrets below
  present the release is Developer-ID signed + Apple-notarized + stapled, so it
  opens with a plain double-click (no `xattr`). A seventh, optional secret adds
  Time Sensitive notifications (*Time Sensitive provisioning*).

### Pre-release: verify a build before the updater offers it

A tag push publishes a normal release that becomes **Latest** at once. The
in-app updater (`UpdateCheck.latestReleaseAPI`,
`api.github.com/repos/k08200/klorn/releases/latest`) and the landing's
`releases/latest/download/Klorn.dmg` link both read Latest, and
**`releases/latest` never returns a pre-release**. So for a risky build (a new
entitlement, signing change, anything that could touch keychain access), cut it
as a pre-release, install the DMG on your own Mac, and promote it only once it
works:

```bash
# 1. Build + publish as a pre-release (run from main; do NOT push the tag yourself)
gh workflow run desktop-release.yml -f tag=desktop-v0.4.NNNNN -f prerelease=true

# 2. Download Klorn.dmg from the pre-release on the Releases page, install, test.

# 3. Promote: it becomes Latest, and installed copies are offered the update
gh release edit desktop-v0.4.NNNNN --prerelease=false --latest
```

- **The tag is created by the run, not by you.** A manual run builds the
  dispatched ref (`main` by default) and the publish step creates
  `desktop-v0.4.NNNNN` at exactly the commit it built (`gh release create
  --target $GITHUB_SHA`). The run fails before building if the tag is not
  `desktop-vX.Y.Z` or already exists. A tag created by the workflow's token does
  not trigger the tag-push run, so there is no second, Latest release.
- **Same build as a tag push.** The bundle version is `${TAG#desktop-v}` either
  way, so `desktop-v0.4.NNNNN` ships as `0.4.NNNNN`; signing, notarization and
  the launch smoke are identical. Only the release flags differ.
- **Not promoting** leaves the previous release as Latest; delete the
  pre-release (and its tag) to abandon it. The pre-release note line at the top
  of the release body stays after promotion; edit it out on the release page.
- `-f prerelease=false` (the default) behaves like a tag push: Latest at once.

### One-time notarization setup

Everything below is done by whoever owns the Apple Developer account (Team
`P89M32649C`). The CI is already wired — it only needs the secrets.

1. **Developer ID Application certificate** → export a `.p12`.
   Xcode › Settings › Accounts › your team › *Manage Certificates* › **+** ›
   *Developer ID Application*. Then in **Keychain Access**, right-click the new
   cert → *Export* → save `DeveloperID.p12` and set an export password.
2. **Base64 the cert** (this is the secret value, not the file):
   ```bash
   base64 -i DeveloperID.p12 | pbcopy   # → MACOS_DEVELOPER_ID_CERT_P12_BASE64
   ```
3. **Sign-identity string** — copy the full quoted name:
   ```bash
   security find-identity -v -p codesigning   # → "Developer ID Application: NAME (P89M32649C)"
   ```
4. **App-specific password for notarytool**: appleid.apple.com › *Sign-In and
   Security* › *App-Specific Passwords* › **+** → the generated `xxxx-xxxx-xxxx-xxxx`.
5. **Set the six repo secrets** (from the repo root, `gh` authenticated):
   ```bash
   base64 -i DeveloperID.p12 | gh secret set MACOS_DEVELOPER_ID_CERT_P12_BASE64
   gh secret set MACOS_DEVELOPER_ID_CERT_PASSWORD   # the .p12 export password
   gh secret set MACOS_SIGN_IDENTITY                # "Developer ID Application: NAME (P89M32649C)"
   gh secret set MACOS_NOTARY_APPLE_ID              # your Apple ID email
   gh secret set MACOS_NOTARY_TEAM_ID               # P89M32649C
   gh secret set MACOS_NOTARY_APP_PASSWORD          # the app-specific password from step 4
   ```
6. **Time Sensitive provisioning profile** (optional; see below):
   ```bash
   base64 -i "Klorn_Desktop_Developer_ID.provisionprofile" | gh secret set MACOS_PROVISION_PROFILE_BASE64
   ```
7. **Cut a notarized release** — push a *new* tag (releases are immutable, so bump
   rather than re-tag `desktop-v0.1.1`):
   ```bash
   git tag desktop-v0.1.2 && git push origin desktop-v0.1.2
   ```
   The workflow detects the cert, signs + notarizes + staples, and publishes the
   release. It becomes "Latest", so the landing "Download for Mac" button —
   which points at `releases/latest/download/Klorn.dmg` — serves it with no
   further change, and the download now opens on a plain double-click.

### Time Sensitive provisioning

Done on 2026-11-13: the explicit App ID `ai.klorn.desktop` ("Klorn Desktop")
has the *Time Sensitive Notifications* capability, and the Developer ID
provisioning profile **"Klorn Desktop Developer ID"** was generated for it
(App ID `P89M32649C.ai.klorn.desktop`, team `P89M32649C`, Time Sensitive on).
Its base64 goes in the repo secret **`MACOS_PROVISION_PROFILE_BASE64`**
(step 6 above).

What the release does (`desktop-release.yml`), Developer ID builds only:

- **Secret set.** The profile is decoded (`security cms -D`) in a temp dir
  and checked against exactly what will be signed
  (`scripts/check-provision-profile.swift`): App ID = team + this bundle's
  `CFBundleIdentifier`, the team, Time Sensitive granted, a Developer ID
  profile (`ProvisionsAllDevices`), not expired, and every restricted
  entitlement in `Klorn.developerid.entitlements` in its allowlist. Any
  mismatch fails the release. Then it is embedded at
  `Contents/embedded.provisionprofile` and the app is signed with
  `Klorn.developerid.entitlements` (`Klorn.entitlements` plus the App ID,
  team and Time Sensitive keys). After signing, and again on the final
  notarized app before the 20 s launch smoke, `scripts/check-signed-app.sh`
  checks the signature's entitlements against the embedded profile and that
  the signing certificate is one the profile lists.
- **Secret not set.** Signed exactly as before with `Klorn.entitlements`,
  with a `::warning::`. The launch smoke asserts there is no profile and no
  Time Sensitive claim. The ad-hoc build never claims it either.

The profile is not secret once shipped (it is inside every downloaded app),
but the workflow never prints it. `scripts/test-check-provision-profile.sh`
(run by `desktop.yml`) tests both scripts against fabricated profiles, and the
release's step order (embed → sign → check → notarize → launch smoke).

**Renewal.** The profile expires in 2044, but it is bound to the Developer ID
Application certificate it was generated with, and **that certificate
expires 2027-02-01**. After renewing the certificate (and updating
`MACOS_DEVELOPER_ID_CERT_P12_BASE64` / `MACOS_SIGN_IDENTITY`), regenerate the
"Klorn Desktop Developer ID" profile with the new certificate and update
`MACOS_PROVISION_PROFILE_BASE64`. With the old profile the release fails at
"Check the signed app's provisioning" ("signed with a certificate the profile
does not list"), before notarization. To ship without Time Sensitive in the
meantime, delete the secret.

## Release assets — both are load-bearing

| Asset | Purpose |
|---|---|
| `Klorn.dmg` | The human install path. The landing links straight to it. |
| `Klorn-macos.zip` | The in-app update channel, nothing else. |

`SelfUpdate.releaseZipURL()` builds
`releases/download/desktop-v<version>/Klorn-macos.zip` from the version string,
and `--self-check` asserts that exact URL. **Renaming or dropping the zip
silently breaks in-app updates for every already-installed copy** — they fall
back to opening the release page. Keep both assets, with these names.

The DMG is not cosmetic. A quarantined app launched from wherever it was
downloaded runs from a read-only `AppTranslocation` mount, so
`SelfUpdate.installTarget()` finds neither `~/Applications/Klorn.app` nor
`/Applications/Klorn.app` and returns `nil` — updates then fail permanently for
that user. The Applications symlink in the DMG window is what gets people to
move the app first, which is the only thing that ends translocation.

Builds are universal (`arm64` + `x86_64`) via `KLORN_ARCHS`, so they run on Intel
Macs too; the workflow asserts both slices are present before publishing. Local
builds stay host-arch unless you set `KLORN_ARCHS="arm64 x86_64"` yourself.

## Tests

The Command Line Tools toolchain ships no XCTest/Testing, so the auth state
machine, JSON decoding, notification planning, dismiss math, real-time signal
parsing, and snooze-time logic are verified by a plain-Swift harness that runs
here:

```bash
swift run KlornMac --self-check    # exit 0 = all pass
```

CI (`desktop.yml`) also runs it through the assembled bundle
(`scripts/make-app.sh debug`, then `./Klorn.app/Contents/MacOS/KlornMac
--self-check`), as the release does: a bundle identity changes what runs.

A full XCTest suite can be added when building under Xcode/CI.

## Layout

| File | Role |
|------|------|
| `KlornApp.swift` | `@main` entry (+ `--self-check`); always-`.regular` app, `AppDelegate` owns the model, the windows, the banner wiring and the hotkey |
| `WindowRouter.swift` | `AppRules` (activation policy, launch / login-launch, ⌥⌘K rules) and `WindowRouter` (launch, reopen, hotkey, banner taps, the shell's `ShellActions`) behind the `MainWindowPresenting` / `OnboardingPresenting` seams |
| `Notifications.swift` | PUSH banners: `PushLedger` (+ stores), `PushBanner`, `PushNotifying` / `SystemPushNotifier`, `PushAlerter`, tap identifiers |
| `Shell/` | the main window shell: `ShellActions.swift`, `ListMode.swift` (`ListMode`), `OffscreenFriendlyScroll.swift`, `TeamsColumn.swift`, `MainNav.swift` (`NavSection`, `LaneFilter`, `NavRules`), `MainShell.swift`, `NavSidebar.swift` |
| `Today/` | the main window's home (M4b): `TodayRules.swift` (pure composition), `TodayScreen.swift`, `TodayPanels.swift` (calendar and assistant panels) |
| `Mail/` | `FullList.swift` (the list column, alone in its file), `WindowMailRow.swift` (`WindowMailRow`, `WindowSearchHitRow`), `MailboxList.swift`, `WaitingOnList.swift`, `CommitmentsList.swift`, `ReadingPane.swift`, `Compose.swift` (`ComposePanel`), `MailSection.swift` (main window: lane bar + list + reader) |
| `Calendar/` | `CalendarScreen.swift`, `EventRows.swift` (upcoming rows, week chips, event popover), `CalendarSection.swift` (main window) |
| `Assistant/` | `AssistantDock.swift`, `AssistantThread.swift` (thread + `ChatBubble`), `AssistantSection.swift` (main window: panes + thread), `BriefingCard.swift` |
| `Onboarding/` | first launch (M6): `OnboardingWindow.swift` (`OnboardingRules`, `OnboardingWindowController`), `OnboardingView.swift` (the window's content, `LaneExplainer`) |
| `Shared/` | `SurfaceState.swift` (M6: `SurfaceState`, `SurfaceStateRules`, `SurfaceStateView`, `ConnectionBanner`, `SignInButtons`, `SolidButtonStyle`); views used by more than one feature: `Controls.swift`, `TierMenus.swift` (`SnoozeMenu`, `TierMenu`), `SenderLabelMenu.swift` (the sender-label correction items and the reply-state rule; the lane chip, reader meta line and correction menu are in `Mail/WindowLaneChip.swift`), `AccountRows.swift` (account rows, diagnostics, update row), `SegmentedBar.swift` (filter tabs, `SourceBadge`) |
| `SettingsWindow.swift` | `Settings` scene root (`TabView`), tab grouping, `SettingsOpener` |
| `MainWindow.swift` | standard main window (M2): `MainWindowController` (a lazily created AppKit `NSWindow`, never a SwiftUI scene; also attaches the sheets, M5) and its rules |
| `Mail/ComposeWindow.swift` | compose window (M5): `ComposeWindowRules`, `ComposeWindowController` (lazily created, driven by the model's `showCompose`) |
| `Shell/MainSheets.swift` | the main window's sheets (M5): `MainSheet`, `MainSheetRules`, the shared modal-card chrome (`modalCard`) |
| `AppCommands.swift` | app menus (`.commands`) and their pure enablement/shortcut rules |
| `ListKeys.swift` | mail list keyboard (M3): pure key rules, the window-scoped key catcher |
| `WindowGeometry.swift` | the on-screen clamp shared by the windows |
| `MeetingSupport.swift` | `MeetingLink` (join-link gate), `meetingAlertPlan`, `meetingStart` |
| `HotKey.swift` | Carbon `RegisterEventHotKey` global shortcut (`⌥⌘K`) |
| `RealtimeClient.swift` | WebSocket wake channel (reuses the API's `/ws` hub) |
| `AppModel.swift` | `@MainActor @Observable` state (auth, queue, poll, snooze/dismiss) |
| `AuthFlow.swift` | nonce-poll sign-in — pure orchestration (injectable deps) + live wiring |
| `APIClient.swift` | async URLSession client, Bearer auth, GET/POST |
| `KeychainStore.swift` | JWT persistence (Keychain generic password) |
| `TokenStore.swift` | Token-store seam: Keychain for the app, in-memory for the offscreen harnesses |
| `Models.swift` | `Tier`, `FirewallItem`, `FirewallResponse` (+ `removingIDs`), auth DTOs |
| `Config.swift` | env-overridable API + web base URLs |
| `EnterCode.swift`, `EnterTyping.swift` | Enter on a sign-in code banner: the rules, and typing through the Accessibility API |
| `Notifications.swift` | pure PUSH-diff planner + `UNUserNotification` poster |
| `Theme.swift` | colors + tier badge (dark-panel tokens) |
| `SelfCheck.swift` | the runnable verification harness |

## Auth flow (reuses the existing server contract)

1. `GET /api/auth/desktop-nonce` → nonce
2. open `…/api/auth/google/login?source=desktop&nonce=` in the OS browser
3. poll `GET /api/auth/desktop-token/:nonce` → `pending` → `{ok, token}`

No in-app OAuth, no custom URL scheme — the same browser-bounce + nonce-poll the
Electron shell used, ported faithfully (and re-verified) to Swift.
