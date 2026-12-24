# Mobile app readiness — 2026-12-24

**Answer.** Not ready to submit today. Most features work, but not every web
feature is in the app, one screen was broken, and nothing has ever run on a
real phone. Start tester builds as soon as the freeze ends; submit after one
pass on a real iPhone and a real Android phone. Do not wait for new features.

**Must be in 1.0.0**

1. [#2090](https://github.com/k08200/klorn/pull/2090) — the Files list was cut
   off and did not scroll. Broken on `main`; fixed in the PR.
2. [#2071](https://github.com/k08200/klorn/pull/2071),
   [#2070](https://github.com/k08200/klorn/pull/2070) and
   [#2086](https://github.com/k08200/klorn/pull/2086) — open, no conflicts.
   (#2073, the store text and checklist, was merged on 2026-12-24.)
3. Decide on **Accounts → Device calendar**. The row says "Turn on" but opens
   "Coming soon". A placeholder is a likely question in store review. Hide it
   for 1.0.0 (recommended).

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
- Not done: a signed-in run against production, a simulator run by hand, any
  physical device. CI only compiles the native apps.

## 1. Features: web and app

| Feature | App | How checked |
|---|---|---|
| Sign in with Google, Apple | NOT VERIFIED | Both are on in production; the round trip on a phone was never run |
| Email sign-in and sign-up | WORKS | `behaviour.spec` · sign-up is open in production |
| Reset a forgotten password | WORKS via the browser | code read; not tested |
| First-run onboarding | MISSING | The app has a welcome screen and a notification explainer; the web's guided setup is not there |
| Home (needs you, meetings, approvals) | WORKS | `screens`, `calendar-month`, `behaviour` specs |
| Mail list, 5 lanes, account filter | WORKS | `mail-behaviour.spec` |
| Move lane, undo, keep sender, Done, Later, multi-select | WORKS | `mail-behaviour`, `drag-lane` specs |
| Star, archive, trash, spam, block sender | MISSING | no such call in the app's `endpoints.ts` |
| Reader, images blocked, links leave the app | WORKS | `mail-behaviour.spec` |
| Compose, reply, reply all, Cc/Bcc, forward, AI draft | WORKS | `mail-behaviour`, `compose-v2`, `compose-ai` specs |
| Attachments: add, open, share | WORKS | `compose-attachments`, `reader-attachments` specs · the phone's share sheet not checked |
| Subscriptions clean-up | WORKS, off in production | `mail-behaviour.spec` · the route answers 404, so the entry is hidden |
| Search: mail, people, events, files | WORKS | `stage2-behaviour.spec` |
| Calendar: week strip, month, day list | WORKS | `calendar-month`, `hub-behaviour` specs |
| Calendar: day/week time grid, year, schedule | MISSING | web only (`view-model.ts`) |
| Create an event, also from a sentence | WORKS | `hub-behaviour.spec` · the sentence step not tested |
| Edit or delete an event | MISSING | no such call in the app |
| Answer an invitation | WORKS | `calendar-rsvp.spec` |
| Team free time | WORKS | `hub-behaviour.spec` · broken on a phone held sideways, fixed in #2090 |
| Assistant chat, event draft card | WORKS | `hub-behaviour.spec`; the card is also in the layout pass |
| Chat: send-approval card | PARTLY | No card in the chat; the same item is under Approvals |
| Chat: mail clean-up card | MISSING | The server returns `mailActionDraft`; `ChatThread.tsx` ignores it, so there is nothing to confirm |
| Chat: open an older conversation | MISSING | the app reopens only the latest |
| Approvals: send, edit, reject | WORKS | `hub-behaviour.spec` |
| Files list | BROKEN on `main` | fixed in #2090 (`hidden-content.spec`) |
| Files: Klorn Drive, Google Drive | off in production | the drive route answers 404, so only mail attachments show |
| Connect Naver, iCloud | WORKS | `hub-behaviour.spec` with sample data · a real mailbox not checked |
| Connect Gmail, Outlook | NOT VERIFIED | needs the browser round trip on a phone |
| Notification settings, quiet hours, languages | WORKS | drawn in the layout pass; saving a change not tested |
| Plan screen | WORKS | `hub-behaviour.spec` |
| Buying and restoring Pro | NOT VERIFIED | store keys and a real store account needed |
| Lane rules, agent mode, connected apps, team management, export, profile and password | MISSING | web only |
| Delete account | WORKS | `hub-behaviour.spec` |
| Sidebar v2, Home name | WORKS | `screens.spec` |
| Push arriving, notification buttons | NOT VERIFIED | needs phones; Android buttons also need `ANDROID_DATA_PUSH_ENABLED` |
| Widgets | NOT VERIFIED | the data they get is tested (`widget.spec`); the widget itself was not run |
| Share into Klorn | NOT VERIFIED | the app side is tested (`share.spec`); the phone's share sheet was not run |

The missing ones can wait for an update. The clean-up card matters most: if the
assistant offers a clean-up in the app, the user cannot confirm it.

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
| New event: the title field's focus ring is cut at its corners | `ui/sheet.css` `.sheet__body` | open, minor |
| Welcome: Terms and Privacy links are 15px tall; our rule is 44px | `screens/login/WelcomeScreen.tsx` | open, minor |
| Settings, English, 360px: "Match device (English)" is cut | `screens/settings/settings.css` | open, minor |
| Reply: a long recipient address is cut beside "Add Cc / Bcc", with no "…" | `screens/mail/reader.css` `.composer__input` | open, minor |
| Subscriptions, Accounts, Home, Add account: long second lines end in "…" | — | intended |

Small-looking chips and round buttons were measured where a tap lands: about
41–44px tall, so close to the rule or on it. In the clipped areas the bottom
bar never hides the end of a list.

## 3. Never checked on a real device (founder)

- Push arriving with the app open, in the background and closed; its buttons
- Face ID / fingerprint lock
- Buying, restoring and managing Pro
- Voice input. Android only: the plugin is not linked on iPhone, where the
  microphone is hidden
- Sharing a photo, link or file into Klorn from another app
- Sign in with Apple and Google; connecting Gmail and Outlook
- Home-screen widgets, the icon's number badge
- The keyboard over the composer, swipes with a finger, Android's back button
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
  change must keep working for people on an older app version.
- **The release workflow has never run** (0 runs). The first one may turn up
  missing keys.
- **Apple review time:** reported target is 50% of submissions within 24 hours
  and 90% within 48 hours, with reports of waits of a week or more
  ([Bitrise](https://bitrise.io/blog/post/app-store-review-times),
  [Apple forums](https://developer.apple.com/forums/thread/841789)). Read in
  search results, not on Apple's own page. No typical time for Google Play was
  looked up.
- **Google Play's 12 testers for 14 days:** applies to **personal** developer
  accounts created after 2023-11-13, before the first production release
  ([Google](https://support.google.com/googleplay/android-developer/answer/14151465)).
  Google's rule names only personal accounts. **Which type Klorn's account is
  is not recorded in the repo**; the founder can see it in Play Console. The
  internal test track does not count.

## 5. Timing

Do not submit today, and do not wait for the coming features either. When the
freeze ends, merge #2090 and the queued mobile PRs, hide the "Coming soon" row,
and make the first tester build the same day. That build is the only way to
start the real-phone checks and, if the Play account is personal, the 14-day
clock, which would then make Android the slower store. Submit the iPhone app
once section 3 passes on one iPhone, apart from Pro if the first version is
free. The features on the way are mostly on the server, so they reach the app
without review; the ones that need app screens (the clean-up card, "Copy code"
from a notification, editing events) fit a 1.0.1 a week or two later. Holding
1.0.0 for them only delays what the first real phones will teach us.
