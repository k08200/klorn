# The phone app: what is done, and what waits for the release

30 December 2026. The founder decided: **no phone release this year; early next
year, once people pay.** New mobile work has stopped. This is the list to start
from again. The founder's own steps, in order, are in
[`founder-store-steps.md`](founder-store-steps.md).

**No physical phone has ever run this app.** "Proven" below means on an Android
emulator, an iPhone simulator or in a browser, as each row says.

## What the founder ordered

| Order | State | Next step |
|---|---|---|
| Study references and rivals, plan the design and the icons | Done: [`mobile-v2-plan.md`](../design/mobile-v2-plan.md) | None |
| Stages 1 to 4 of that plan (safety and readability, convenience, phone features, large screens) | Merged. Screens and forms are checked by browser tests. Widgets, Siri, notification buttons and the app lock were never seen on a phone | Try them on both phones: step 22 of the founder's list |
| Invitations: answer without a mail to the organizer | Merged; browser tests. Off on the server | Turn on the server switch when the calendar work says so |
| Widgets show numbers only | Merged; the data is tested, the widget itself was not run | Step 22 |
| The seven design remarks: lane colours, the assistant's name and icon, no diamonds, softer font, file colours | Merged (#1996, #2062); seen in pictures | None |
| Glass finish, web and phone | Merged (#1995, #2056); seen in pictures | None |
| The B2 Solid icon and the start picture | Merged (#2049) | See it on a real home screen in the first test build |
| No "beta" label in the app and store texts | Merged (#2086) | None |
| Repair the notification question | Merged (#2094). No notification has reached a phone | Server push values (step 17), then one test mail |
| Hide the calendar of the device itself | Merged (#2101); the row stays away until the feature exists | None |
| Is a separate mobile web design needed? | Asked for as an analysis only; nothing was built | Decide after the release |
| Delete the account in the app | **Failed on Android until 30 December, fixed in this branch.** Proven three times in a row on Android 16: account made in the app, deleted in the app, then the same sign-in refused. Against a server started for the test | Once more in the first signed build, with a throwaway account |
| Opening the app never ends in an empty screen | Fixed in this branch and in #2278. 20 cold starts and 150 reloads on Android 15, none blank | None |
| Release on both stores | Waits | See below |

## Built and switched off

Not in a store build until someone has tried them on a real phone. To turn one
on, set the variable to `1` in the release build; `founder-store-steps.md`,
decision 4, asks which ones.

| What | Variable | Checked so far |
|---|---|---|
| Lane rules, connected apps, team | `VITE_LANE_RULES`, `VITE_CONNECTED_APPS`, `VITE_TEAM_ADMIN` | Every step tapped on Android 16 with sample data; browser tests. No real mailbox or team |
| Customers to reply to | `VITE_CUSTOMER_REPLIES` | Browser and emulator with sample data. The try build has it on |
| Star, archive, trash; spam and block; edit an event; earlier chats | `VITE_MAILBOX_ACTIONS`, `VITE_SPAM_BLOCK`, `VITE_EVENT_EDIT`, `VITE_CHAT_HISTORY` | Browser tests |
| Calendar day, week, year; profile and data; assistant permissions; sending from the chat; first run | `VITE_CALENDAR_GRID`, `VITE_PROFILE_DATA`, `VITE_AGENT_MODE`, `VITE_CHAT_SEND`, `VITE_FIRST_RUN` | Browser tests |

Two server switches also stay off until a real phone has shown the notification
buttons: `CODE_MAIL_RING_ENABLED` and `ANDROID_DATA_PUSH_ENABLED`.

## What waits for the release

| What | State | Exact next step |
|---|---|---|
| Google Play account | None | Step 1. A personal account must first run a closed test with 12 people for 14 days, so this comes first |
| Apple | Membership exists; no app record | Steps 5 to 9 |
| Certificates and signing | None made for the phone app; the 12 GitHub secrets were missing on 24 December | Steps 8, 11 and 13. iPhone signing is made by the release workflow from the key of step 8 |
| Prices and selling Pro | Built, off (`MOBILE_PURCHASES_ENABLED`). Never bought once | Decide free or Pro (decisions 1 to 3), then steps 14 to 16 |
| Notifications | The app is ready; the server had no phone push values on 24 December | Steps 9, 12 and 17 |
| First test build | The release workflow has never made one | Step 18, then 19 to 22 |
| The file for the founder's phone | Made and opened once on an emulator; not installed on a phone, on the founder's word. It is deleted by itself on 6 January 2027 | Run **Mobile Try Build** again on `main`; how to install it is in `apps/mobile/README.md` |
| Live updates (new app code without the store) | Not built and not chosen. A "please update" screen exists | After the release: add the store address (step 26). Decide then whether live updates are worth it |
| Store texts, pictures, privacy answers | Drafts in `apps/mobile/store-pack/` | Read them again against the app of that day, then steps 23 to 25 |

The dates in the older notes are out of date. Count again from the day the Play
account is confirmed.

## Before the first build next year

1. Bring `main` up to date and run the gate in `CLAUDE.md`.
2. Run **Mobile Try Build** and try it on one Android phone: sign in, read, send
   to yourself, delete an event, disconnect a mail account, delete a throwaway
   account.
3. Do the same on an iPhone through TestFlight.
4. Look at Android 17. Google's emulator image kept restarting on the test
   machine before any app was installed, so the newest version checked is 16.

## Later

- On an emulator, only the account deletion was proven. Deleting an event and
  disconnecting an account send the same kind of request and have not been tried
  there.
- Nothing in the app reports a failure to us; that needs a server route and new
  privacy answers for the stores.
- A permanent iPhone browser-engine check in CI was offered, not decided.

The emulator scripts are on the branch `claude/mobile-device-check-1798208183`
(`apps/mobile/device-check/`). It is not meant to be merged. Do not point the
sign-up script at the live server.
