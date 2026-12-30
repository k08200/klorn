# Mobile app readiness — 2026-12-24

> **Update, 24 December, 13:45 UTC.** Every fix listed below is merged
> (#2086, #2089–#2095, #2101, #2102). Copy code on notifications is merged too
> (#2110). The API is served from the Oracle VM since about 11:40 UTC, so "when
> the freeze ends" in section 5 now reads "now". What only the founder can do is
> in [`founder-store-steps.md`](founder-store-steps.md).

| | iOS | Android |
|---|---|---|
| App code for 1.0.0 | merged; simulator build passes in CI | merged; debug build passes in CI |
| Signed build | none: the release workflow has 0 runs | none; the first `.aab` is uploaded by hand |
| Blocked by | founder account steps, GitHub secrets, APNs values on the server | founder account steps, GitHub secrets, Firebase values on the server |
| Run on a physical phone | never | never |
| Store review | not submitted | not submitted; **no Play developer account exists yet**, and a new personal one needs 12 testers for 14 days |
| Earliest submit (estimate) | 2027-01-11 | about 2027-01-18 to 01-25 (personal account: the founder has no business registration) |

The dates assume the first signed builds exist by 28 December and are followed
by two weeks on real phones. Each day later moves them by a day.

**Checked later on 24 December:** none of the 12 GitHub secrets for the phone
builds exist, and the server has no phone push values, so no phone can get a
notification yet. The Apple membership (team `P89M32649C`) exists from the Mac app.

**Two server settings stay off until Copy code is seen on a real phone.**
`CODE_MAIL_RING_ENABLED` can then open to a cohort.
`ANDROID_DATA_PUSH_ENABLED` cannot: it is a plain on/off for every Android
device. A founder-first step needs a small server change first.

---

*As written earlier on 24 December:*

**Answer.** Not ready to submit today. The first pass used sample data in a
desktop browser and looked better than it was. Running the app against a real
local server, in Safari's engine, on an Android 15 emulator and on an iPhone
simulator found bugs that would have reached every user: **no phone would have
received a single notification**, and links in a mail did nothing on iPhone.
All of them are fixed (the PRs were open at the time; they are merged now). No physical phone has run the app yet.

**Must be in 1.0.0**

1. [#2094](https://github.com/k08200/klorn/pull/2094) — notifications never
   registered on either platform, and buying Pro could never start. An Android
   build made without the Firebase file also closed as soon as push was on.
2. [#2093](https://github.com/k08200/klorn/pull/2093) — links in a mail did
   nothing on iPhone.
3. [#2091](https://github.com/k08200/klorn/pull/2091) — a deleted mail left the
   app blank; a send could say "nothing was sent" when it may have been;
   invitations were reported as sent when they were not; Korean attachment
   names broke on Android.
4. [#2090](https://github.com/k08200/klorn/pull/2090) — the Files list was cut
   off and did not scroll.
5. [#2095](https://github.com/k08200/klorn/pull/2095) — forms kept their buttons
   behind the iPhone keyboard; text at 200% overlapped in the tab bar, Calendar
   and Assistant; the side menu did not fit a phone held sideways.
6. [#2092](https://github.com/k08200/klorn/pull/2092) — server only: Activity
   showed raw codes such as `action.awaitingApproval`.
7. [#2086](https://github.com/k08200/klorn/pull/2086) — no beta labels.
   (#2070, #2071 and #2073 are merged.)
8. **Secret `ANDROID_GOOGLE_SERVICES_JSON_BASE64`** must be set before the first
   Android build, or it has no notifications. Whether it is set could not be
   read from here.
9. **Device calendar row hidden** (`VITE_DEVICE_CALENDAR`, off): it said "Turn
   on" but opened "Coming soon", a likely question in store review.

## How this was checked

- `main` at `8153cbf8`. The layout pass ran on `main` + #2071 + #2070 + #2086,
  because that is what would ship.
- **"e2e" below means the real app UI in Chromium with sample data.** It proves
  the screens and the requests they make. It does not prove the live server,
  a real mailbox or a phone.
- Whole e2e suite on `main`: 529 passed. With #2090: 534 passed. Unit tests:
  462 passed.
- Production was read without signing in: which sign-ins are offered, whether
  sign-up is open, and which routes answer 404 (switched off).
- **Real local server.** The app was also run against this repo's own API and a
  Postgres database with 65 mails, 8 events, long names and wide newsletters: a
  FREE and a PRO user, each with production-like and all-on flags. Sign-up,
  sign-in, five lanes, reading, Done, Later, lane move, reply, search, new
  event, files, approvals, chat, adding an account, settings and account
  deletion were all driven. No Google, Naver or AI keys were present, so real
  sending, syncing and AI answers were not exercised. The database had the paywall
  off, so FREE limits were read in code only.
- Every call the app makes (about 93) was matched to a server route.
- **Safari's engine (what iPhone uses):** the whole e2e suite ran in Playwright
  WebKit: 464 passed, 101 failed. 94 need a Chromium-only fold emulation, 6 use
  a Ctrl shortcut, and one was real (mail links, #2093).
- **Android 15 emulator, real WebView:** every main screen, the keyboard, back,
  sharing text into Klorn, dark mode, text at 200%, sideways, relaunch.
- **iPhone simulator:** installs, opens, locks, and shows every main screen with
  the Korean keyboard. Built with sample data on both.
- Not done: a signed-in run against production, any physical phone, a real push,
  a real purchase, the Android upload of a Korean file name (the emulator
  refused the plain-http test server).

## 1. Features: web and app

*This table is kept up to date (last: 25 December). The rest of the page is as
checked on 24 December.*

| Feature | App | How checked |
|---|---|---|
| Sign in with Google, Apple | NOT VERIFIED | Both are on in production; the round trip on a phone was never run |
| Email sign-in and sign-up | WORKS | `behaviour.spec` · sign-up is open in production |
| Reset a forgotten password | WORKS via the browser | code read; not tested |
| First-run onboarding | BUILT, OFF | `VITE_FIRST_RUN` · `first-run.spec`. Smaller than the web's guided setup: connect an account, then see the lanes fill |
| Home (needs you, meetings, approvals) | WORKS | `screens`, `calendar-month`, `behaviour` specs |
| Home: "Customers to reply to" | ON in the store builds, none made yet | `VITE_CUSTOMER_REPLIES` in `mobile-release.yml` · `customer-replies.spec`, Android emulator and iPhone simulator with sample data · a real mailbox and a real phone not checked |
| Mail list, 5 lanes, account filter | WORKS | `mail-behaviour.spec` |
| Move lane, undo, keep sender, Done, Later, multi-select | WORKS | `mail-behaviour`, `drag-lane` specs |
| Star, archive, trash, spam, block sender | BUILT, OFF | `VITE_MAILBOX_ACTIONS`, `VITE_SPAM_BLOCK`, plus their server switches · `mailbox-actions`, `spam-block` specs |
| Reader, images blocked, links leave the app | WORKS | links fixed in #2093; a tap on a real iPhone not checked. Limits there: a mail address opens the phone's mail app, and pinch-to-enlarge does nothing |
| Compose, reply, reply all, Cc/Bcc, AI draft | WORKS | `mail-behaviour`, `compose-v2`, `compose-ai` specs |
| Forward | BUILT, OFF | no app switch: the button shows once the server lets this user forward with the exact text shown first (`WEB_FORWARD_ENABLED`, with `COMPOSE_V2_ENABLED`) · `compose-v2.spec` |
| Undo send | BUILT, OFF | no app switch: the server holds the mail (`MAIL_V3`); the app counts down, offers Undo, and says "sent" only once it has left · `held-send.spec` with sample data · not tried on a phone or with a real mailbox |
| Attachments: add, open, share | WORKS | `compose-attachments`, `reader-attachments` specs · the phone's share sheet not checked |
| Subscriptions clean-up | WORKS, off in production | `mail-behaviour.spec` · the route answers 404, so the entry is hidden |
| Search: mail, people, events, files | WORKS | `stage2-behaviour.spec` |
| Calendar: week strip, month, day list | WORKS | `calendar-month`, `hub-behaviour` specs |
| Calendar: day/week time grid | BUILT, OFF | `VITE_CALENDAR_GRID` (`TimeGrid.tsx`); the List view is the schedule. Reading only: no drag, no tap on an empty hour |
| Calendar: year | BUILT, OFF | `VITE_CALENDAR_GRID` (`YearGrid.tsx`) · `calendar-year.spec`. A month is the button, not a day |
| Create an event, also from a sentence | WORKS | `hub-behaviour.spec` · the sentence step not tested |
| Edit or delete an event | BUILT, OFF | `VITE_EVENT_EDIT` · `event-edit.spec`; a real calendar not checked |
| Answer an invitation | WORKS, off in production | `calendar-rsvp.spec` |
| Team free time | WORKS, team accounts off in production | `hub-behaviour.spec` · broken on a phone held sideways, fixed in #2090 |
| Assistant chat, event draft card | WORKS | `hub-behaviour.spec`; the card is also in the layout pass |
| Chat: send-approval card | BUILT, OFF | `VITE_CHAT_SEND`; without it the same item is under Approvals |
| Chat: mail clean-up card | WORKS | `mail-card-model.ts`, `ChatThread.tsx` |
| Chat: open an older conversation | BUILT, OFF | `VITE_CHAT_HISTORY` · `chat-history.spec` |
| Approvals: send, edit, reject | WORKS | `hub-behaviour.spec` |
| Files list | WORKS | fixed in #2090 (`hidden-content.spec`) |
| Files: Klorn Drive, Google Drive | off in production | the drive route answers 404, so only mail attachments show |
| Connect Naver, iCloud | WORKS | `hub-behaviour.spec` with sample data · a real mailbox not checked |
| Connect Gmail, Outlook | NOT VERIFIED | needs the browser round trip on a phone |
| Notification settings, quiet hours, languages | WORKS | drawn in the layout pass; saving a change not tested |
| Plan screen | WORKS | `hub-behaviour.spec` |
| Team management | BUILT, OFF | `VITE_TEAM_ADMIN` · `team.spec`. A real team not checked. Seats, billing and a new owner stay on the web |
| Connected apps | BUILT, OFF | `VITE_CONNECTED_APPS` · `connected-apps.spec`. A real connection not checked. On the web only: what an app did |
| Lane rules | BUILT, OFF | `VITE_LANE_RULES` · `lane-rules.spec`. A real mailbox not checked. On the web only: rules in your own words |
| Assistant permissions (agent mode) | BUILT, OFF | `VITE_AGENT_MODE` · `agent-mode.spec`. On the web only: always-allowed tools, how often it runs, "run now" |
| Name, password, a copy of the data | BUILT, OFF | `VITE_PROFILE_DATA` · `profile.spec` |
| Buying and restoring Pro | NOT VERIFIED | it never started; fixed in #2094. Store keys and a real store account needed |
| Delete account | WORKS since 30 December | failed on Android before that; see [`mobile-release-later.md`](mobile-release-later.md) |
| Sidebar v2, Home name | WORKS | `screens.spec` |
| Push arriving, notification buttons | NOT VERIFIED | it never registered; fixed in #2094. Arrival still needs phones; Android buttons also need `ANDROID_DATA_PUSH_ENABLED` |
| Widgets | NOT VERIFIED | the data they get is tested (`widget.spec`); the widget itself was not run |
| Share into Klorn | WORKS for text on Android | run on the emulator; files, photos and iPhone not run |

**Switched off in production** (each answers "Route not found" signed out on
2026-12-24): answering invitations, team accounts, iCloud calendar, every Files
drive, subscriptions clean-up, other IMAP mailboxes, and undo after a lane move
(moving itself works through an older route). A user of 1.0.0 will not see
these until the server flags are on. Turning them on later needs no build, but
tell Apple about them in the review notes: guideline 2.5.19 (October 2026) bans
hidden or dormant features.

The missing ones can wait for an update. **BUILT, OFF** means finished behind a
build switch and never tried on a real phone; which of them go into 1.0.0 is row
4 of the founder's decisions in [`founder-store-steps.md`](founder-store-steps.md).

## 2. Layout

29 screens and sheets × 360, 390, 430px × light, dark × Korean, English = 348
screens. All loaded, none threw an error, and no page scrolled sideways. A
first run was thrown away because it captured some screens while loading.
Hidden content was also searched for at 360×640, 390×780, 844×390 (sideways)
and 1024×768.

| Problem | File | State |
|---|---|---|
| Files: last rows hidden, no scrolling | `screens/files/files.css` `.file-list` | fixed in #2090 |
| Team free time sideways: slots squeezed to 30px and drawn over the row below | `screens/calendar/calendar.css` `.slots` | fixed in #2090 |
| New event: "Fill in" / "채우기" breaks onto two lines | `calendar.css` `.new-event__quick` | fixed in #2090 |
| Search: focus ring cut off at the top | `screens/search/search.css` | fixed in #2090 |
| New event: the title field's focus ring is cut at its corners | `ui/sheet.css` `.sheet__body` | fixed in #2131 |
| Welcome: Terms and Privacy links are 15px tall; our rule is 44px | `screens/login/WelcomeScreen.tsx` | fixed in #2131 |
| Settings, English, 360px: "Match device (English)" is cut | `screens/settings/settings.css` | fixed in #2131 |
| Reply: a long recipient address is cut beside "Add Cc / Bcc", with no "…" | `screens/mail/reader.css` `.composer__input` | fixed in #2131 |
| Subscriptions, Accounts, Home, Add account: long second lines end in "…" | — | intended |

Small-looking chips and round buttons were measured where a tap lands: about
41–44px tall, so close to the rule or on it. In the clipped areas the bottom
bar never hides the end of a list.

## 3. Never checked on a real device (founder)

- **Push arriving** with the app open, in the background and closed; its buttons
- Tapping a link in a mail on iPhone
- Face ID / fingerprint lock
- Buying, restoring and managing Pro
- Voice input. Android only: the plugin is not linked on iPhone, where the
  microphone is hidden
- Sharing a photo, link or file into Klorn from another app
- Sign in with Apple and Google; connecting Gmail and Outlook
- Home-screen widgets, the icon's number badge
- Swipes with a finger
- Staying signed in after a restart; opening with no network

## 4. How releases work

- **The app carries its own screens.** `capacitor.config.ts` has no
  `server.url`.

| Change | Needs a store build and review? |
|---|---|
| Server: triage, prompts, flags, bug fixes | No. Reaches the app at once |
| The website (`packages/web`) | No, and it does not change the app |
| Any screen or text in `apps/mobile/src` | Yes |
| Native code, plugins, permissions, icon, widgets | Yes |

- **What ships:** the app in `apps/mobile/src`. `mobile-release.yml` runs
  `npm run build && npx cap sync` without `KLORN_MOBILE_SHELL`. The shell build
  is only compiled in CI.
- **Updating without the stores:** no such path exists in the repo. So a server
  change must keep working for people on an older app version. From 1.0.0 the
  app sends its version (`X-Klorn-App`) and asks `GET /api/mobile/update` at
  start. Once `MOBILE_MIN_VERSION_IOS` or `MOBILE_MIN_VERSION_ANDROID` is set on
  the server, older copies show "please update" and nothing else. Both are unset.
  Set one only when that version is live in the store for everyone. The
  server ignores a minimum above `MOBILE_PUBLISHED_VERSION_…`.
- **Updates are always reviewed, and that is normal.** Apple reviews one version
  at a time per platform, and the current version stays on sale meanwhile.
- **The release workflow has never run** (0 runs). The first one may turn up
  missing keys.
- **Apple review time:** Apple states at least 50% of submissions in under 24
  hours and 90% in under 48
  ([Apple](https://developer.apple.com/distribute/app-review/)). No official
  figure for Google Play was found.
- **Google sign-in approval is done** (OAuth verification, 2026-10-03,
  `SECURITY.md`), so the 100-user limit does not apply.
- **Google Play's 12 testers for 14 days:** applies to **personal** developer
  accounts created after 2023-11-13, before the first production release
  ([Google](https://support.google.com/googleplay/android-developer/answer/14151465)).
  Google's rule names only personal accounts. **Which type Klorn's account is
  is not recorded in the repo**; the founder can see it in Play Console. The
  internal test track does not count.

## 5. Timing

1. **When the freeze ends:** merge the queued mobile PRs, then make the first
   test builds (TestFlight, Play internal and closed). If the Play account is
   personal, the 14 days start only with the closed test and 12 testers.
2. **About two weeks on real phones:** section 3, on at least one iPhone and one
   Samsung phone. Fix what turns up in one or two batches.
3. **Then submit 1.0.0.** Two things need not be waited for. The redesign is
   already in the app (#2055, #2056, #2062, #2049); the remaining waves are web,
   Windows and Mac. Auto-tidy moves mail on the server, so it reaches the app
   without a build; its switches are planned for the web only.
4. **After that:** one app update every two to four weeks, several changes at a
   time. From 26 October to
   24 December, 38 commits touched the app against 316 for the server.
