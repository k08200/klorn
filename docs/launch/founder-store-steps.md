# Store release: the founder's steps, in order

> **Paused, 30 December 2026.** The release comes early next year. Where things
> stand: [`mobile-release-later.md`](mobile-release-later.md).

One list, 24 December 2026. Only what needs your own accounts. Background and
the reasons: [`mobile-store-setup.md`](mobile-store-setup.md).

**Rules**

- Never paste a key, password or `.p8` / `.jks` / `.json` file into a chat.
  Secrets go straight into GitHub or the server, and a copy into a password
  manager.
- Every "GitHub secret" below is made at
  <https://github.com/k08200/klorn/settings/secrets/actions/new>: type the name
  exactly as written, paste the value, **Add secret**. Skip names that already
  exist in <https://github.com/k08200/klorn/settings/secrets/actions>.
- **Who:** steps marked **you** need your sign-in, your money, your identity or
  your consent. Steps marked **PC** can be done by the session on your computer
  once the files are there; it must read each secret from its file and never
  print it. **You + PC**: you sign in and press the last button, it does the
  rest.

## What exists today

Checked on 24 December 2026 by name only; nobody read a value.

| | State |
|---|---|
| Apple Developer membership | **exists** (team `P89M32649C`; the Mac app is signed with it). Do not enrol again |
| The 12 GitHub secrets the phone builds read | **none exist** |
| Phone push on the server | **off**: no Apple push values, no `FIREBASE_SERVICE_ACCOUNT`. No phone can get a notification until step 17 |
| `REVENUECAT_WEBHOOK_AUTH` on the server | missing |
| Google Play developer account | none |

**What can be reused from the Mac app's seven secrets: the Team ID only.** It is
`P89M32649C` and is already public in this repository, so `APPLE_TEAM_ID` needs
no lookup. The rest does not fit: the Developer ID certificate and its profile
sign apps handed out *outside* the App Store, and the notary Apple ID and
password check Mac apps. Uploading an iPhone app needs the new key in step 8.
The Sign in with Apple key on the server is not a push key either.

## Decisions for the founder

Nothing waits for these. The work goes on with the default; change it any time.

| # | Question | Default until you say otherwise | What to know |
|---|---|---|---|
| 1 | **Start free, or sell Pro at once?** | **Free.** In-app purchase is built but switched off on the server (`MOBILE_PURCHASES_ENABLED`) | See the next two points before you choose |
| 2 | **What may a free account do in the app?** | Nothing changes: read and sorted mail, one mail account, calendar view, a small daily assistant allowance | Free accounts **cannot send or reply to mail or create events** (that is Pro since 29 November). With purchases off, a new phone user has no way in the app to get it. Fine for testers; weak for a public store launch |
| 3 | **When does the Apple subscription go to review?** | Later, with a small update | Apple reviews the *first* subscription together with a new app version, and must be able to buy it then. So free now and Pro later costs one more upload on iPhone. On Google Play the switch alone is enough |
| 4 | **Which finished but switched-off features go into 1.0.0?** Star / archive / trash, report spam / block a sender, edit / delete a calendar event, opening earlier chats, the first-run guide for a new user (`VITE_FIRST_RUN`), sending a mail from the chat (`VITE_CHAT_SEND`), the calendar's Day, Week and Year views (`VITE_CALENDAR_GRID`), a Profile and data page (name, password, a copy of the data; `VITE_PROFILE_DATA`), the assistant permissions screen in Settings (`VITE_AGENT_MODE`), lane rules in Settings (`VITE_LANE_RULES`), connected apps in Settings (`VITE_CONNECTED_APPS`), and team management in Settings (`VITE_TEAM_ADMIN`) | **Off.** They stay out until someone has tried them on a real phone | **The "Customers to reply to" list on Home is already on in the store builds;** nothing to decide there. It can be tried first, without a store account: on GitHub, Actions → **Mobile Try Build** → Run workflow makes an Android app with that list on; how to install it is in `apps/mobile/README.md` ("Try it on an Android phone"). It shows your real mail, and "Mark as done" is offered on a Gmail mail only once `CUSTOMER_REPLY_GMAIL_DONE_ENABLED` is on at the server. Each is a build switch (`VITE_…=1`), so turning one on needs a new upload. Archive and trash also need `MAIL_CLEANUP_ENABLED` on the server; spam and block need `MAIL_SPAM_ACTIONS_ENABLED` and `SENDER_BLOCK_ENABLED` as well. Event edit / delete (`VITE_EVENT_EDIT`) needs the server fix that reports a change Google refused, and Edit shows on Google events only with `CALENDAR_RSVP_ENABLED` on |

**Recommendation:** testers start free now. Before the public store release,
either switch purchases on, or let free accounts send mail. The second one also
changes the website and the price page, so it is yours alone to decide.

## The short version

1. **Today, you:** steps 1, 1b, 2 and 4.
2. **iPhone next** (it waits for nothing on Google's side): steps 5–9, 17, 18, 19.
3. **Android when the Play account is confirmed:** steps 10–13, 17, 18, 20, 21.
4. **Selling Pro** (14–16) can wait, but the RevenueCat keys (step 15) are built
   into the app: a build made without them can never sell. Do 14–16 before
   step 18 if you can, even when you start free; the server switch keeps it off.

## Part 1 — Start today (these have waiting time)

- [ ] **1. Make the Google Play developer account.** _(you)_ There is none yet, and
      nothing on Android can start without it.

      | | Personal | Organisation |
      |---|---|---|
      | Cost | US$25, once | US$25, once |
      | Needs | a government ID and a credit card, both in your legal name | the same checks, plus a registered business and its **D-U-N-S number** (free from Dun & Bradstreet) |
      | Waiting | identity check | D-U-N-S: Google says up to 30 days; Korean applicants report about 5 working days |
      | Before the public store | closed test: **12 testers opted in for 14 days in a row**, then Google's review of the request, usually 7 days or less | no such test |
      | Can sell Pro | yes | yes |
      | Earliest on Google Play (estimate) | **about 26 January to 1 February 2027** | about 18 January if the D-U-N-S comes in a week; mid-February if it takes 30 days |

      **Decided: personal.** The founder has no business registration
      (24 December 2026), so an organisation account is not open now and the
      personal one can start today. Google describes personal accounts as being
      for students, hobbyists and amateurs, so organisation is the better home
      for Klorn once there is a registered business.

      Changing later: a personal account cannot simply be switched. You open a
      second account (another US$25) and transfer the app; test groups do not
      move with it.

      **How:** <https://play.google.com/console/signup> → **Personal** →
      developer name `Klorn` → your legal name and address exactly as on your ID
      → pay → finish every verification task. Before you confirm, read what the
      page says will be shown publicly: an account that sells may show your legal
      name and address. That point could not be checked for this list.
- [ ] **1b. Find testers now.** _(you)_ Ask 15 to 20 people with an Android
      phone for their Google account address: if one of exactly 12 leaves for a
      day, the 14 days start again. They must really use the app; Google can ask
      for more testing if they do not.
- [ ] **2. Apple agreements.** _(you)_ <https://appstoreconnect.apple.com/business> →
      **Paid Apps** → accept, then fill in bank and tax. Needed to sell Pro.
- [ ] **3. Play payments profile.** _(you)_ Play Console → Settings → Developer account
      → Payments profile. Needed to sell Pro.
- [ ] **4. Read "Decisions for the founder" above.** _(you)_ The default is to start
      free: steps 2, 3 and part 4 can then wait.

## Part 2 — Apple (about 40 minutes)

- [ ] **5. App Group.** _(you + PC)_
      <https://developer.apple.com/account/resources/identifiers/list/applicationGroup>
      → `+` → App Groups → Description `Klorn`, Identifier `group.ai.klorn.app`.
- [ ] **6. Three App IDs.** _(you + PC)_
      <https://developer.apple.com/account/resources/identifiers/list> → `+` →
      App IDs → App → *Explicit*. `ai.klorn.app` may be in the list already
      (Sign in with Apple uses it): then open it and add what is missing. For each, open App Groups → Configure → tick
      `group.ai.klorn.app` → Save.

      | Description | Bundle ID | Also enable |
      |---|---|---|
      | `Klorn` | `ai.klorn.app` | Push Notifications, Sign in with Apple, App Groups |
      | `Klorn Widgets` | `ai.klorn.app.widgets` | App Groups |
      | `Klorn Share` | `ai.klorn.app.share` | App Groups |

- [ ] **7. App record.** _(you + PC)_ <https://appstoreconnect.apple.com/apps> → `+` → New
      App: iOS, name `Klorn`, language Korean or English, bundle ID
      `ai.klorn.app`, SKU `klorn-ios`, Full Access.
- [ ] **8. Upload key.** _(you, then PC)_
      <https://appstoreconnect.apple.com/access/integrations/api> → Team Keys →
      `+` → name `GitHub CI`, access **Admin** → Generate → download the `.p8`
      (only once). That is your part. Four GitHub secrets:

      | Name | Value |
      |---|---|
      | `ASC_KEY_ID` | the Key ID in that row |
      | `ASC_ISSUER_ID` | the Issuer ID above the list |
      | `ASC_KEY_P8_BASE64` | the `.p8` as base64 (command below) |
      | `APPLE_TEAM_ID` | `P89M32649C` |

- [ ] **9. Notification key.** _(you)_
      <https://developer.apple.com/account/resources/authkeys/list> → `+` → name
      `Klorn APNs`, tick **Apple Push Notifications service (APNs)** → download
      the `.p8`. Its values go on the server in step 17.

**Putting a file into a GitHub secret (PC session, PowerShell).** Nothing is
shown on screen; run it once per file:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\file")) | gh secret set ASC_KEY_P8_BASE64 --repo k08200/klorn
```

By hand instead: end the line with `| Set-Clipboard` and paste into GitHub.

## Part 3 — Android (about 40 minutes)

- [ ] **10. App.** _(you + PC)_ <https://play.google.com/console> → Create app → name
      `Klorn`, App, Free.
- [ ] **11. Upload keystore.** _(PC)_ First look for an old one: the website already
      lists one signing fingerprint for `ai.klorn.app`, so a `.jks` file may
      exist. If not, in a terminal with Java:

      ```
      keytool -genkeypair -v -keystore klorn-upload.jks -alias klorn-upload -keyalg RSA -keysize 4096 -validity 10000
      ```

      Four GitHub secrets: `ANDROID_KEYSTORE_BASE64` (the file as base64),
      `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`klorn-upload`),
      `ANDROID_KEY_PASSWORD`. The PC session can make the file and set all four; you
      save the file and its passwords in your password manager, for good.
- [ ] **12. Firebase, for notifications.** _(you + PC)_ <https://console.firebase.google.com>
      → the Klorn project (or Add project) → add an Android app, package
      `ai.klorn.app` → download `google-services.json`. GitHub secret
      `ANDROID_GOOGLE_SERVICES_JSON_BASE64` (the file as base64). Without it the
      Android app gets no notifications. Then Project settings → Service
      accounts → **Generate new private key**; that file goes on the server in
      step 17.
- [ ] **13. Automatic uploads.** _(you + PC)_
      <https://console.cloud.google.com/iam-admin/serviceaccounts> → Create →
      name `klorn-play-upload`, no roles → Keys → Add key → JSON. GitHub secret
      `PLAY_SERVICE_ACCOUNT_JSON` (the whole file, not base64). Play Console →
      Users and permissions → Invite → that account's address → for Klorn:
      *Release apps to testing tracks* and *Manage testing tracks*.

## Part 4 — Selling Pro (can wait if you start free; about 1 hour)

Purchases stay off until `MOBILE_PURCHASES_ENABLED` is set on the server:
`cohort` lets only your own account try it, `true` opens it to everyone.

- [ ] **14. The product in both stores.** _(you + PC)_ App Store Connect → Klorn →
      Subscriptions → group `Klorn Pro` → product ID `klorn_pro_monthly`, 1
      month. Play Console → Monetise → Subscriptions → product ID
      `klorn_pro_monthly`, one monthly auto-renewing base plan `monthly`. The
      website's price is $19.99 a month; the store price is yours to set.
- [ ] **15. RevenueCat.** _(you + PC)_ <https://app.revenuecat.com> → project `Klorn` → add
      the App Store app and the Play Store app (`ai.klorn.app` for both) →
      upload the store keys RevenueCat asks for on each app's page (Apple: an
      In-App Purchase key; Google: a service account file) →
      import both products → one entitlement `pro` with both → one offering,
      marked **current**, with the monthly package first. API keys → two GitHub
      secrets: `VITE_REVENUECAT_IOS_KEY` (`appl_…`) and
      `VITE_REVENUECAT_ANDROID_KEY` (`goog_…`).
- [ ] **16. RevenueCat → Klorn.** _(you + PC)_ Integrations → Webhooks → URL
      `https://api.klorn.ai/api/webhook/revenuecat`, Authorization header: a long
      random value from your password manager. The same value goes on the server
      in step 17. Without it a purchase does not switch the account to Pro.

## Part 5 — The server (about 10 minutes)

- [ ] **17. Server values.** _(PC)_ They live in `/opt/klorn/api.env` on the Oracle VM
      (`docs/deploy/oracle-cloud.md`), not on Render any more. Do this together
      with the session that looks after the server; do not send the values in a
      message.

      | Name | Value |
      |---|---|
      | `APNS_KEY_P8`, `APNS_KEY_ID` | step 9 |
      | `APNS_TEAM_ID` | `P89M32649C` |
      | `APNS_BUNDLE_ID` | `ai.klorn.app` |
      | `APNS_PRODUCTION` | `true` |
      | `FIREBASE_SERVICE_ACCOUNT` | the private-key file from step 12 |
      | `REVENUECAT_WEBHOOK_AUTH` | step 16 (only if selling Pro) |
      | `MOBILE_PURCHASES_ENABLED` | leave it out to start free; see part 4 |

      One line per value: the `.p8` with its line breaks written as `\n`, the
      Firebase file as one-line JSON. Then `sudo /opt/klorn/update.sh`; the API
      restarts, about a minute. The log must say `[PUSH-DEVICE] FCM configured`.
      Do the Apple values as soon as step 9 is done; Android's can follow.

## Part 6 — First test build, then real phones

- [ ] **18. Build.** _(you)_ <https://github.com/k08200/klorn/actions/workflows/mobile-release.yml>
      → Run workflow → version `1.0.0`. It reaches testers only, never the public
      stores.
- [ ] **19. iPhone.** _(you)_ App Store Connect → Klorn → TestFlight → add yourself as an
      internal tester → install with the TestFlight app.
- [ ] **20. Android.** _(you + PC)_ From that run download `klorn-android-release` → Play
      Console → Testing → Internal testing → Create release → upload the `.aab`
      (by hand this once). Then copy the **App signing key certificate SHA-256**
      from the app integrity page and give it to a session. It is public.
- [ ] **21. Personal account:** _(you)_ open a **closed** test the same day and add the
      testers from step 1b. The internal test does not count. After 14 days:
      Play Console → Dashboard → **Apply for production**, and answer what the
      testers said and what was changed.
- [ ] **22. Try it on both phones:** _(you)_ sign in (Google, Apple, email); a mail
      notification with the app closed; **Copy code** on a sign-in code mail;
      a link in a mail; the app lock; a widget; sharing a photo into Klorn; a
      purchase (only if purchases are on); deleting a throwaway account.

## Part 7 — Submit

- [ ] **23. Demo account for reviewers:** _(you + PC)_ `apps/mobile/store-pack/review-notes.md`
      section 1 (about 1 hour).
- [ ] **24. Listing:** _(you + PC)_ texts in `apps/mobile/store-pack/metadata.md`
      (starting free: its part "If 1.0.0 starts free"), privacy
      answers in `privacy-labels.md`, screenshots from
      <https://github.com/k08200/klorn/actions/workflows/mobile-store-assets.yml>.
- [ ] **25. Submit** _(you)_ in both consoles, with *manually release* chosen on Apple.
- [ ] **26. After the release:** give a session the App Store address of Klorn
      (`https://apps.apple.com/…`). It goes on the server as `MOBILE_STORE_URL_IOS`,
      so a later "please update" screen can open it. Leave the two minimum
      versions unset until an old version really has to stop. Then the server
      also has to be told which version is live in the store
      (`MOBILE_PUBLISHED_VERSION_…`); it ignores a minimum above that.

## How the Android dates were worked out

These are estimates, not promises. Each day a step slips moves the date by a day.

| | Personal | Organisation, D-U-N-S in a week |
|---|---|---|
| Account ready | 29 December (assumes a few days of checks) | 8 January |
| First build in testers' hands | 4 January (closed test, reviewed by Google) | 8 January (internal test) |
| Allowed to submit | apply 18 January, answer by 25 January | 11 January |
| On Google Play | 26 January to 1 February | about 18 January |

The iPhone app does not wait for any of this: earliest submit stays 11 January.

Sources: Google's
[tester rule and review time](https://support.google.com/googleplay/android-developer/answer/14151465),
[account types](https://support.google.com/googleplay/android-developer/answer/13634885),
[fee and ID](https://support.google.com/googleplay/android-developer/answer/6112435),
[app transfer](https://support.google.com/googleplay/android-developer/answer/6230247) and
[D-U-N-S note](https://android-developers.googleblog.com/2023/07/boosting-trust-and-transparency-in-google-play.html).
They were read through a search tool, not opened directly. "Cannot be switched"
and the 5 working days come from other developers, not from Google.
