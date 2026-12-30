# Klorn for Windows

A deliberately thin Tauri v2 shell around the hosted web app. The window IS
app.klorn.ai; the shell adds exactly these things:

- **single instance** — a second launch shows and focuses the first window
- **the opener plugin** — so the web app can hand Google OAuth to the SYSTEM
  browser (Google rejects OAuth inside embedded webviews, RFC 8252)
- **OS banners** for PUSH-lane mail and meetings starting soon (parity with
  the Mac app, founder decision 2026-10-15) — one shell command,
  `show_banner` (`src/banner.rs`), backed by the notification plugin
- **close-to-tray** — closing the window hides it; the tray icon's
  *Open Klorn* / *Quit Klorn* (Korean on a Korean-locale Windows) bring it back
  or quit for real.
- **start at sign-in, opt-in** — `tauri-plugin-autostart` (`src/autostart.rs`).
  OFF until the user accepts the web app's one-time prompt or turns it on in
  Settings → Notifications; see *Start at sign-in* below.
- **theme-matched window background** — `#0A0A0B` on a dark OS, white on a
  light one, so the frame does not flash before the page paints
- **the shell bridge** (`src/bridge.rs`, `src/bridge.js`) — an initialization
  script that stamps `data-shell="tauri"`, `data-os="win"` and
  `data-win-role="main|quick|reader"` on `<html>` and exposes
  `window.__klornShell` (settings, pop-out, Quick Ask handoff, tray feed)
- **the window frame** (`src/chrome.rs`) — Windows' own title bar by default;
  `mica` or Klorn's own 48px title bar by setting, Snap Layouts kept in both
  (see *Window frame* below)
- **tray + taskbar badge** (`src/tray.rs`, `src/badge.rs`) — the one "needs
  you" count on the tray tooltip, the tray menu and a taskbar overlay badge,
  plus the next two events (*Join* only for known meeting links)
- **toast buttons** (`src/actions.rs`) — Copy code on mail with a live
  sign-in code (ON by default); Later / Done on mail and Join / Snooze on
  meetings, behind the `toastActions` setting (OFF by default). Never an
  approval
- **pop-out readers** (`src/windows.rs`) — Ctrl+O on an open mail opens it in
  its own window
- **Quick Ask** (`src/quick.rs`, `src/hotkey.rs`) — Ctrl+Alt+K from anywhere
  opens a small Assistant window (`/assistant/quick`) that answers and never
  approves; the shortcut can be changed or turned off
- **shell settings** (`src/settings.rs`) — `shell-settings.json` in the app
  config folder (see *Shell settings* below)

The web app detects this shell through the IPC global Tauri injects
(`window.__TAURI_INTERNALS__`) — see `packages/web/src/lib/native/shell.ts` —
and takes its PKCE poll login flow. The deep-link relay flow stays
Capacitor-only.

## How banners work

WebView2 has no dependable Web Push, so the shell does not use it. The web
app's bell already receives every real-time `notification` frame over its
websocket. The server tags a frame `alert: "push"` (PUSH-lane mail, including
the urgent sweep that shares its bell row) or `alert: "meeting"` (meeting
starting soon) — and only when the user's notification preferences and quiet
hours allow that category, the same gate Web Push uses
(`packages/api/src/notify/desktop-alert.ts`). Inside the shell the bell hands
frames to `packages/web/src/lib/native/tauri-notify.ts`, which banners tagged
frames once per notification id by invoking the shell's `show_banner` command.
Untagged frames (QUEUE / INFO / SILENT, agent notes, briefings) never banner;
an untagged meeting frame, or an untagged PUSH frame that names no single
mail (the gate said no), is recorded as seen so it can never banner later. An
untagged PUSH frame about one mail is **held** instead — see *Quiet hours
while Klorn is running* below.

The ids live in a per-account ledger — in memory for the session, persisted
to `localStorage` (`klorn.desktopAlerts.ledger:<userId>`: the user id plus
opaque notification ids, no mail content) — so they survive a restart.

The plugin replaces `window.Notification` in the webview, so the bell's
generic browser-notification path is skipped inside Tauri — otherwise every
frame would become a toast.

**Toast content (decision N1).** A frame about one mail carries `mail`
(`{ emailId, title, body }`, the same shape as the device push): the toast's
title is the sender, its body the subject plus the judge's reason on a second
line. Other frames keep their own title and message.

**Clicking a banner (decision N1).** `show_banner` also takes `open`, the
in-app page a click opens — accepted only as `/today` or `/email/<id>` (uuid /
cuid characters), checked again in Rust.

On Windows the shell posts the toast itself (WinRT, `banner.rs`
`post_protocol_toast`) with `activationType="protocol"` and a launch URI
`klorn://toast?open=<page>&receipt=<row id>` (`src/toast_link.rs`). A click —
on the toast on screen **or in the Action Center**, with Klorn running or quit
— makes Windows launch `Klorn.exe "<uri>"` through the `klorn` scheme the
installer registers (`tauri.conf.json` → `plugins.deep-link.desktop.schemes`;
Tauri's NSIS template writes `HKCU\Software\Classes\klorn` on install and
removes it on uninstall). Running: the single-instance plugin hands the URI to
the running copy, which shows, un-minimizes and focuses the window, reports
the receipt and opens the page through the web app's router
(`components/desktop-toast-router.tsx`, `window.__klornOpenToast`), or a plain
navigation when the router is not mounted yet. Quit: Klorn starts with the URI,
loads the page instead of the sign-in page, and reports the receipt once that
page (same origin and path) has loaded and the web app installed its click
hook (polled for ~10 s); a receipt whose page has not loaded within 60 s is
dropped.

Why not the notification plugin: tauri-plugin-notification 2.7 reports a
click only **while the toast is on screen** (its `NotificationBuilder::show`
docs; its notify-rust wait thread takes one event per toast and ends when the
toast times out into the Action Center). Klorn is an unpackaged app and the
installer registers no COM activator (`ToastActivatorCLSID`), so Windows has
no in-process callback for an Action Center click; protocol activation is
what it supports for such apps. The plugin still posts the toast (on-screen
clicks only, `banner::on_action`) when the shell's own WinRT post fails, and
in non-Windows dev builds.

Limits: a `cargo tauri dev` / `cargo build` run has no `klorn` scheme
registered and posts under PowerShell's AppUserModelID, so a click there opens
nothing; an installed shell built before this change keeps the old on-screen
only behaviour until it is reinstalled. Not yet verified on a Windows machine
beyond the release workflow's smoke test (scheme registered, a `klorn://`
launch reaches the running copy and shows its window).

**Receipts.** The web app reports what became of a toast to
`POST /api/notifications/desktop/receipts`
(`packages/web/src/lib/native/desktop-receipts.ts`), keyed on the bell row id
(`kind: "notification"`): `shown` when `show_banner` posted it (`true`; a
shell built before receipts answers nothing for a posted toast, `false` means
the OS refused permission), `clicked` when a click reaches the shell (from
the Action Center too, see above) — the page passed the row id as `receipt`,
Rust checks it is a uuid, carries it in the launch URI and hands it back
through `window.__klornToastClicked` (installed by
`desktop-toast-router.tsx`). The catch-up summary stands for several rows and
reports nothing. Fire-and-forget: one request at a time, at most 30 a minute
(the server allows 60 per user), a network error or 5xx retried after 2 s and
10 s and then dropped, a 4xx never retried, a 429 pauses the queue a minute.
`shown` works with any installed shell (an older shell answers nothing even
when the OS refused permission, which desktop Windows does not do); `clicked`
from the Action Center needs a shell built with protocol activation, and a
click on a running Klorn is not reported while the page's router is not
mounted (the same case in which a click falls back to a plain navigation).

**Toast buttons.** Copy code is ON by default and follows no setting; the
others need `toastActions`, OFF by default. Each button is its own
protocol launch, `klorn://toast?act=<later|done|join|snooze>&open=…&receipt=…`,
so it works from the Action Center too (buttons posted through the plugin
would only work while the toast is on screen). Mail toasts (`/email/<id>`)
carry **Later** and **Done**: the page asks the notification-action API for a
one-time token (`POST /api/notification-actions/token`) and spends it on
`POST /api/notification-actions/:id/later|done`. Meeting toasts carry **Join**
(the meeting link from `/api/calendar/next`, opened only when its host is a
known meeting service and the meeting is on or starts within 15 minutes) and
**Snooze** (the same toast again in 5 minutes, posted by the shell). A button
acts where it is: the window is not brought forward. When an act cannot finish
(signed out, offline, the API off) the shell posts one notice that says so and
opens the mail on click. A mail with a
live sign-in code (the frame's `codeExpiresAt`) carries **Copy code** first: on
the click the page reads the code
(`POST /api/notifications/desktop-verification-codes/<emailId>`) and hands it
to `copy_code` (`src/clipboard.rs`). It is never in the toast, a link or a log,
it is marked to stay out of Windows' clipboard history and cloud clipboard, and
it is cleared after 45 seconds, or when Klorn quits, if it is still what Klorn
put there. Once the code is gone the notice opens the mail.

**Enter.** While the server's `CODE_ENTER` is open to the user, a code toast
has **Enter** before Copy code: one click types the code into the field the
cursor was in (`src/enter.rs` decides, `src/typing.rs` types). The web app asks
`GET …/desktop-verification-codes/<emailId>/enter` before it posts the toast; a
404 leaves Copy code alone. The app asks the same again on every click and types
only on a fresh answer, so closing `CODE_ENTER`, a newer code from the same
sender or no connection also stops toasts already shown. Then:

- the app that was in front gets the focus back, and the address of the page
  the cursor is in is compared on this computer. It is sent nowhere;
- a host equal to one the server lists, over https (reviewed sign-in hosts
  only): the page fetches the code, `enter_code` takes it once and types it,
  checking each digit in the field before the next;
- another site: nothing is typed or copied, the notice names both and offers
  Copy code, and the server counts it without a name;
- a browser page whose address cannot be read: the same, without a count. An
  app built on Chromium (Slack and the like) counts as one unless it shows a web
  address, so Enter is refused there and Copy code stays;
- a native app, any other host of the sender, or a sender that proves no site:
  the notice asks first, and the next click agrees to that window and page only.
  It names the page's host or the program, never the window's title;
- no text field, or Windows refuses the focus: nothing is copied; the notice
  offers Enter and Copy code again. A program running as administrator is
  recognised first: Windows drops input sent to it;
- the typing stops on a page that had passed: the code is copied as above and
  the notice says to paste it, after clearing the field if digits were in.

Klorn never presses the Enter key. Only the handle of the window in front is
kept, in memory, while a code toast is live. The workflow types made-up codes
into Chrome and Edge (`cargo test typing::tests::live -- --ignored`). In Firefox it
found no text field there, so nothing is typed and Copy code stays. A click on
a real toast is checked by hand in an installed build.

No button ever
approves, sends, deletes or forwards:
approvals stay in the Assistant.

Real-time banners only arrive while Klorn is running (window open or in the
tray) and its websocket is connected; there is no server push to a quit app,
and the API keeps no replay of frames sent while the socket was down.

### Catch-up after quit, restart or sleep

Every bell refetch — on start, on socket reconnect, on focus / network return,
and the 60 s poll — also runs a catch-up pass. Common rules (mirroring the Mac
app's `PushLedger`):

- **source: the bell's own rows**, not the PUSH/MEETING lanes. The urgent-mail
  row is written only when the server decided to interrupt for a mail (after
  its recency, dedupe and interrupt-budget gates), and its id is the id the
  live frame carries — one ledger, so live and catch-up never banner the same
  mail twice. `type: "meeting"` rows are the meeting-starting-soon reminders.
- **silent baseline** on the first pass for an account, so a first launch
  (or a new account signing in) never dumps old mail; each account keeps its
  own ledger;
- **each id once**, across restarts; rows younger than 30 s are left to their
  live frame;
- **each mail once**: a mail toast also records `mail:<emailId>`, so a second
  bell row for the same mail (a re-ring from before 2026-11-15, when "Clear
  all" still deleted the rows the sweep's dedupe reads, or a race between the
  two ring paths) neither toasts live nor is caught up — the Mac keys its
  ledger on the mail's attention item the same way.

**Urgent mail (decision N6,
`packages/web/src/lib/native/desktop-push-catchup.ts`).** For unseen,
unread urgent-mail rows from the last 72 h that name one mail
(`sourceEmailId`, written by the firewall push and by a one-mail urgent
sweep), the shell asks `GET /api/notifications/desktop-catchup?ids=…`
(`packages/api/src/notify/desktop-catchup.ts`). The server keeps only mails
that are still an OPEN PUSH item and not read in the mailbox (read in Gmail,
or bulk-marked read in Klorn, which leaves the bell row unread — as on the
Mac), shapes each like every mail notification
(N1, in the user's notification language) and applies the live frame's gate:

- **exactly one** missed mail → that mail's normal toast, opening it;
- **two or more** → one summary toast, "N urgent emails while Klorn was
  closed", body "Sender1, Sender2, Sender3 +k", opening Today;
- **quiet hours** → `held`: nothing is shown or recorded, and the shell asks
  again at most every 5 minutes, so the toast comes after quiet hours end;
- urgent-mail alerts turned off → nothing.

Not caught up: rows written before this change and urgent-sweep rows that
batch several mails (neither names one mail).

**Quiet hours while Klorn is running** (as the Mac's `HeldBanners`). The
server sends an urgent mail's frame untagged. Unless that mail was already
toasted, its id is not recorded but *held* (`AlertLedger.held`, at most 200,
newest kept), so the catch-up above asks about the row on the first bell
refetch after it is 30 s old, gets `held`, and asks again at most every 5
minutes. The first answer after quiet hours end shows it the N6 way: one mail
as itself; two or more as ONE summary, titled "N urgent emails during quiet
hours" when every mail in it rang live (the response's `heldSummaryTitle`, in
the user's notification language), "…while Klorn was closed" as soon as one of
them came without a live frame (Klorn closed, asleep or offline).

- The server drops what no longer deserves a toast: mail already read in the
  mailbox, handled, or no longer an open PUSH item (so held MEETING-lane mail
  never toasts late, as on the Mac). "Clear all" marks the rows read and hides
  them from the bell, so cleared mail is never asked about.
- A mail toasted once — live or caught up — never toasts again.
- The held ids live in the persisted ledger, so a restart during quiet hours
  keeps them: the first catch-up after relaunch asks about the same rows (any
  missed while Klorn was down switch the summary to the "closed" title).
- The server's own quiet-hours summary (`notify/quiet-hours-summary.ts`) rings
  only Web Push / Telegram / FCM / APNs, never this shell: the desktop toasts
  once and the phone once.
- Any untagged frame about one mail is held, whatever the gate's reason. With
  urgent-mail alerts turned off the answer is empty and the row is recorded
  (one extra catch-up request per urgent mail); a gate lookup error, which
  also untags the frame, now toasts about a minute late instead of never (two
  or more such mails would carry the quiet-hours title — accepted, rare).
- Meeting reminders held by quiet hours stay dropped — stale by morning, as on
  the Mac.

**Meetings (`desktop-catchup.ts`).** At most 5 banners per pass, newest
first; reminders older than 2 minutes (they are written 1–5 minutes before the
start, so later the meeting may be under way) and rows already read on another
device are recorded without a banner. Category opt-outs come from
`GET /api/automations`; quiet hours are not re-evaluated for meetings.

## Start at sign-in

Opt-in, like the Mac's login item; the shell never enables it on its own.

- `tauri-plugin-autostart` writes a `Run` registry entry when the user says
  yes and removes it when they turn it off. The plugin uses `auto-launch`'s
  default *Dynamic* mode: per-user (`HKCU`) when Klorn runs unelevated, as the
  per-user NSIS install does; it would write the machine-wide (`HKLM`) entry
  only if Klorn itself ran as administrator.
- One-time prompt (decision N5, `packages/web/src/components/autostart-prompt.tsx`,
  rules in `lib/native/autostart-prompt.ts`): a modal "Keep Klorn running in
  the background?" with *Not now* and *Open at login* (the primary, initially
  focused button; Esc = *Not now*), shown once after sign-in, only inside
  this shell, only while start-at-sign-in is off. The answer is kept in
  `localStorage` (`klorn.desktopAutostart.promptAnswer`) and never asked again;
  a failed enable shows an error toast instead of re-asking.
- Setting: Settings → Notifications → *Start at sign-in*
  (`app/settings/_sections/launch-at-login-row.tsx`), rendered only in this
  shell.
- A sign-in launch carries `--autostart` and starts in the tray with the window
  hidden; the webview still loads the app and connects, as after
  close-to-tray. *Open Klorn* in the tray, or launching Klorn again, shows it.
  Not verified on Windows yet: whether a hidden window loads the app when the
  network is not up at sign-in (the service worker's cached shell should
  serve the navigation, and the bell reconciles on `online`), and what the
  user sees if the session has expired (a hidden `/login` — no banners until
  they open Klorn).

## Window frame

`windowChrome` in the shell settings picks the main window's frame (read at
start; a change applies on the next start):

- `system` (default) — Windows' own title bar.
- `mica` — Windows' title bar and caption buttons over the Mica backdrop,
  dark mode following the OS theme. Where Mica is unavailable (Windows 10,
  Windows 11 before 22H2) the caption is painted in the canvas colour.
- `custom` — Klorn's 48px title bar with search, drawn by the page over an
  undecorated window. Its maximize button is covered by a small native child
  window that answers `WM_NCHITTEST` with `HTMAXBUTTON`, so hovering it still
  shows Windows 11's Snap Layouts flyout (WebView2 covers the client area, so
  an HTML button alone never would). The bar paints the Mica fallback
  surfaces `#F3F3F3` / `#202020`, not live Mica. Settings does
  not offer it for now: in 4 of 160 recorded first starts on Windows 11 the bar
  came late or was not seen, and the cause is not known
  (`OWN_TITLE_BAR_OFFERED` in `packages/web/src/lib/native/window-frame.ts`).

The default is one line, `DEFAULT_CHROME` in `src/settings.rs`.

The page draws the `custom` bar, so it is used only while the page is there: a
page that shows no bar within two seconds (no network, a server that does not
answer) gets Windows' own title bar until one does (`src/bar.rs`). The main
window stays on `app.klorn.ai`; any other web address opens in the system
browser.

With Windows' high-contrast mode on at start both fall back to `system`; the
custom bar's CSS also follows `forced-colors`. Before Windows 11 `custom` falls
back to `system` as well. Up to 0.4.0 the default was `system` and was written
to the file with any other setting, so a stored `system` without
`windowChromeChosen` counts as no choice. `KLORN_WIN_CHROME` overrides the
setting for one run (testing).

The frame is checked with a real pointer and keys by
`scripts/frame-check.ps1`, started by hand from the workflow "Desktop Windows
frame check" (Windows 11 and Windows Server runners, about half an hour each).
Run it before a release that changes the window. One of its limits: in each of
20 first starts with the app data deleted, Windows' bar must give way within
15 s, counted from the moment the window opens.

## Shell settings

`%APPDATA%\ai.klorn.desktop.win\shell-settings.json`, read at start and
written by `set_shell_settings` (validated field by field in Rust; an unknown
field is refused):

| Field | Default | |
|---|---|---|
| `quickAskEnabled` | `true` | the global Quick Ask shortcut (founder decision: ON by default) |
| `quickAskShortcut` | `"Ctrl+Alt+K"` | 2–3 modifiers including Ctrl or Alt, plus a letter, digit or F1–F12; Win, Space and Alt+F4 are refused |
| `windowChrome` | `"system"` | `system` / `mica` / `custom` |
| `windowChromeChosen` | `false` | set when a person picks the frame; not part of a patch |
| `toastActions` | `false` | the toast buttons but Copy code (`KLORN_TOAST_ACTIONS=1` for one run) |
| `trayUpNext` | `true` | the tray's Up next section |

The tray menu also has a *Quick Ask shortcut* check item. A shortcut another
app already holds is refused and the old one kept.

## Security: what the remote origin may call

The whole UI is a remote origin, so `capabilities/default.json` exposes the
IPC bridge to `https://app.klorn.ai` via `remote.urls`. Tauri expands that to
exactly that host, https only, any path — no subdomains, no http. The grant is
least privilege:

| Permission | Why |
|---|---|
| `opener:allow-open-url` scoped to `https://**`, `mailto:*` | OAuth in the system browser |
| `allow-show-banner` (the app's own command, `src/banner.rs`) | post a banner: title + body (control characters removed except one line break in the body, clamped to 120 / 240 characters in Rust) the page a click opens (`/today` or `/email/<id>` only, checked in Rust) and the bell row id a click's receipt names (a uuid only, checked in Rust); permission checked in Rust |
| `autostart:allow-enable`, `allow-disable`, `allow-is-enabled` | start at sign-in. No command takes an argument: the `Run` entry's program path and `--autostart` are fixed in `src/autostart.rs` |
| `core:app/event/path/webview/window:default` | `core:default` spelled out minus `core:tray`, `core:menu`, `core:image`, `core:resources` |
| `allow-get-shell-settings`, `allow-set-shell-settings` | the shell settings above: a closed set of fields, each validated in Rust |
| `allow-set-tray-state` | the tray feed: a count (clamped) and two up-next rows (clamped text; a Join link kept only for https meeting hosts on an allowlist) |
| `allow-toast-action-result` | an act name and a boolean, so the shell can say when a button's act failed |
| `allow-copy-code` | 4 to 8 digits (checked in Rust) onto the clipboard, cleared after 45 seconds |
| `allow-chrome-control`, `core:window:allow-start-dragging` | the custom title bar: minimize, maximize / restore, hide; dragging |
| `allow-open-popout` | one mail id (checked in Rust) into a reader window on app.klorn.ai |

Every shell command refuses any window but the one it is for: the main
window's commands answer only `main`. Quick Ask (`capabilities/quick.json`)
gets the read-only core sets, the opener (https) and its own `quick_hide` /
`quick_handoff`; pop-out readers (`capabilities/reader.json`) get the
read-only core sets and the opener, nothing else. Banners stay with the main
window: the web app's `tauri-notify.ts` skips any window whose bridge role is
not `main`, so a second window never posts or swallows one. No
page can create a window itself: no `create-webview-window` permission is
granted anywhere.

Why `core:default` is spelled out: enabling the `tray-icon` feature compiles
the tray commands, and `core:default` would then let the page create, replace
or hide tray icons and menus, and `core:image` can load an image from a path.
None of that is needed by the web app, so it is not granted.

No notification-plugin command is granted. Its `notify` takes the whole
NotificationData — icon path, attachments, schedule, sound — and on Windows an
icon becomes a `file:///` toast image source, so a compromised page could
point it at a UNC path. `show_banner` fixes everything but the text and the
in-app page a click opens.

No shell, fs, http or process permission is granted. A compromised page (XSS
on app.klorn.ai) could at worst open a browser tab, post a toast, open a mail
in a second window, minimize or move Klorn's own window, put a few digits on
the clipboard, change the shell settings above, or switch Klorn's own start-at-sign-in on or off — it cannot
choose what Windows runs. The only custom IPC input is `show_banner`'s
strings, sanitized in Rust (and already validated and capped by
`desktop-alerts.ts` on the web side); `open` can only name Today or one mail
on app.klorn.ai, and `receipt` only a uuid (hex digits and dashes), so the
click script it is spliced into cannot be broken out of.

The `klorn://` scheme is reachable from outside too: any web page can open a
`klorn://toast?…` link once the browser's own "Open Klorn?" prompt is
accepted. Such a link gets exactly what a toast click gets, through the same
checks (`toast_link::parse`): the window is shown, Today or one mail by id is
opened, and `clicked` is reported for a bell row id — which the receipts
endpoint accepts only for the caller's own rows and stamps on the first report
only. Anything else in the link is dropped.

## Build

```
cd apps/desktop-win/src-tauri
cargo check          # compiles on any OS
cargo test           # banner sanitizing, toast XML and buttons, click routes and receipt ids, klorn:// links, tray menu and Join allowlist, badge, settings, shortcuts, frame geometry, bridge config, theme colour, sign-in launch flag
cargo tauri build    # NSIS installer, Windows only
```

`icons/icon.ico` is a PNG-embedded multi-size .ico built from the brand mark
(`cargo tauri icon`). The tray uses the same window icon.

## Not yet wired

- ~~Windows release workflow~~ → `.github/workflows/desktop-win-release.yml`, tag `desktop-win-v*`
- Code signing (separate founder decision; SmartScreen warns until then).
- In-app updater (the web content is live; only shell changes need a reinstall).
- A settings screen for the shell settings in the web app (the bridge exposes
  `__klornShell.getSettings` / `setSettings`; until then, the tray's Quick Ask
  check item and the JSON file).
- A pop-out layout on the web side (`?popout=1`, `data-win-role="reader"`):
  the reader window loads the normal mail page for now.
- The landing's Windows card still points at the web app until an installer
  exists — flip `data-win-href` only after the first release is live.
