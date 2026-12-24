# Store release: the founder's steps, in order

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
- If a step is already done, tick it and go on. Sign in with Apple already works
  in production, so an Apple developer account and one Apple key exist.

## Part 1 — Start today (these have waiting time)

- [ ] **1. Make the Google Play developer account.** There is none yet, and
      nothing on Android can start without it.

      | | Personal | Organisation |
      |---|---|---|
      | Cost | US$25, once | US$25, once |
      | Needs | a government ID and a credit card, both in your legal name | the same checks, plus a registered business and its **D-U-N-S number** (free from Dun & Bradstreet) |
      | Waiting | identity check | D-U-N-S: Google says up to 30 days; Korean applicants report about 5 working days |
      | Before the public store | closed test: **12 testers opted in for 14 days in a row**, then Google's review of the request, usually 7 days or less | no such test |
      | Can sell Pro | yes | yes |
      | Earliest on Google Play (estimate) | **about 26 January to 1 February 2027** | about 18 January if the D-U-N-S comes in a week; mid-February if it takes 30 days |

      **Recommendation: personal, today**, unless you already have a business
      registration (사업자등록). Its waiting time is known and starts at once,
      and nothing here shows a registered business. If you do have one, choose
      organisation: apply for the D-U-N-S today and skip the 12 testers. Google
      describes personal accounts as being for students, hobbyists and amateurs,
      so organisation is the better home for Klorn in the long run.

      Changing later: a personal account cannot simply be switched. You open a
      second account (another US$25) and transfer the app; test groups do not
      move with it.

      **How:** <https://play.google.com/console/signup> → choose the type →
      developer name `Klorn` → your legal name and address exactly as on your ID
      → pay → finish every verification task. Before you confirm, read what the
      page says will be shown publicly: an account that sells may show your legal
      name and address. That point could not be checked for this list.
- [ ] **1b. If personal: find testers now.** Ask 15 to 20 people with an Android
      phone for their Google account address: if one of exactly 12 leaves for a
      day, the 14 days start again. They must really use the app; Google can ask
      for more testing if they do not.
- [ ] **2. Apple agreements.** <https://appstoreconnect.apple.com/business> →
      **Paid Apps** → accept, then fill in bank and tax. Needed to sell Pro.
- [ ] **3. Play payments profile.** Play Console → Settings → Developer account
      → Payments profile. Needed to sell Pro.
- [ ] **4. Decide: sell Pro in version 1.0.0, or start free?** Free skips steps
      2, 3 and all of part 4, and one round of review questions.

## Part 2 — Apple (about 40 minutes)

- [ ] **5. App Group.**
      <https://developer.apple.com/account/resources/identifiers/list/applicationGroup>
      → `+` → App Groups → Description `Klorn`, Identifier `group.ai.klorn.app`.
- [ ] **6. Three App IDs.**
      <https://developer.apple.com/account/resources/identifiers/list> → `+` →
      App IDs → App → *Explicit*. For each, open App Groups → Configure → tick
      `group.ai.klorn.app` → Save.

      | Description | Bundle ID | Also enable |
      |---|---|---|
      | `Klorn` | `ai.klorn.app` | Push Notifications, Sign in with Apple, App Groups |
      | `Klorn Widgets` | `ai.klorn.app.widgets` | App Groups |
      | `Klorn Share` | `ai.klorn.app.share` | App Groups |

- [ ] **7. App record.** <https://appstoreconnect.apple.com/apps> → `+` → New
      App: iOS, name `Klorn`, language Korean or English, bundle ID
      `ai.klorn.app`, SKU `klorn-ios`, Full Access.
- [ ] **8. Upload key.**
      <https://appstoreconnect.apple.com/access/integrations/api> → Team Keys →
      `+` → name `GitHub CI`, access **Admin** → Generate → download the `.p8`
      (only once). Four GitHub secrets:

      | Name | Value |
      |---|---|
      | `ASC_KEY_ID` | the Key ID in that row |
      | `ASC_ISSUER_ID` | the Issuer ID above the list |
      | `ASC_KEY_P8_BASE64` | the `.p8` as base64 (command below) |
      | `APPLE_TEAM_ID` | Team ID, <https://developer.apple.com/account> → Membership details |

- [ ] **9. Notification key.**
      <https://developer.apple.com/account/resources/authkeys/list> → `+` → name
      `Klorn APNs`, tick **Apple Push Notifications service (APNs)** → download
      the `.p8`. Its values go on the server in step 17.

Base64 on Windows (PowerShell). It copies the result, ready to paste:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\file")) | Set-Clipboard
```

## Part 3 — Android (about 40 minutes)

- [ ] **10. App.** <https://play.google.com/console> → Create app → name
      `Klorn`, App, Free.
- [ ] **11. Upload keystore.** First look for an old one: the website already
      lists one signing fingerprint for `ai.klorn.app`, so a `.jks` file may
      exist. If not, in a terminal with Java:

      ```
      keytool -genkeypair -v -keystore klorn-upload.jks -alias klorn-upload -keyalg RSA -keysize 4096 -validity 10000
      ```

      Four GitHub secrets: `ANDROID_KEYSTORE_BASE64` (the file as base64),
      `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`klorn-upload`),
      `ANDROID_KEY_PASSWORD`. Keep the file and passwords for good.
- [ ] **12. Firebase, for notifications.** <https://console.firebase.google.com>
      → the Klorn project (or Add project) → add an Android app, package
      `ai.klorn.app` → download `google-services.json`. GitHub secret
      `ANDROID_GOOGLE_SERVICES_JSON_BASE64` (the file as base64). Without it the
      Android app gets no notifications. Then Project settings → Service
      accounts → **Generate new private key**; that file goes on the server in
      step 17.
- [ ] **13. Automatic uploads.**
      <https://console.cloud.google.com/iam-admin/serviceaccounts> → Create →
      name `klorn-play-upload`, no roles → Keys → Add key → JSON. GitHub secret
      `PLAY_SERVICE_ACCOUNT_JSON` (the whole file, not base64). Play Console →
      Users and permissions → Invite → that account's address → for Klorn:
      *Release apps to testing tracks* and *Manage testing tracks*.

## Part 4 — Selling Pro (skip if 1.0.0 is free; about 1 hour)

- [ ] **14. The product in both stores.** App Store Connect → Klorn →
      Subscriptions → group `Klorn Pro` → product ID `klorn_pro_monthly`, 1
      month. Play Console → Monetise → Subscriptions → product ID
      `klorn_pro_monthly`, one monthly auto-renewing base plan `monthly`. The
      website's price is $29.99 a month; the store price is yours to set.
- [ ] **15. RevenueCat.** <https://app.revenuecat.com> → project `Klorn` → add
      the App Store app and the Play Store app (`ai.klorn.app` for both) →
      import both products → one entitlement `pro` with both → one offering,
      marked **current**, with the monthly package first. API keys → two GitHub
      secrets: `VITE_REVENUECAT_IOS_KEY` (`appl_…`) and
      `VITE_REVENUECAT_ANDROID_KEY` (`goog_…`).
- [ ] **16. RevenueCat → Klorn.** Integrations → Webhooks → URL
      `https://api.klorn.ai/api/webhook/revenuecat`, Authorization header: a long
      random value from your password manager. The same value goes on the server
      in step 17. Without it a purchase does not switch the account to Pro.

## Part 5 — The server (about 10 minutes)

- [ ] **17. Server values.** They live in `/opt/klorn/api.env` on the Oracle VM
      (`docs/deploy/oracle-cloud.md`), not on Render any more. Do this together
      with the session that looks after the server; do not send the values in a
      message.

      | Name | Value |
      |---|---|
      | `APNS_KEY_P8`, `APNS_KEY_ID` | step 9 |
      | `APNS_TEAM_ID` | the Team ID from step 8 |
      | `APNS_BUNDLE_ID` | `ai.klorn.app` |
      | `APNS_PRODUCTION` | `true` |
      | `FIREBASE_SERVICE_ACCOUNT` | the private-key file from step 12 |
      | `REVENUECAT_WEBHOOK_AUTH` | step 16 (only if selling Pro) |

## Part 6 — First test build, then real phones

- [ ] **18. Build.** <https://github.com/k08200/klorn/actions/workflows/mobile-release.yml>
      → Run workflow → version `1.0.0`. It reaches testers only, never the public
      stores.
- [ ] **19. iPhone.** App Store Connect → Klorn → TestFlight → add yourself as an
      internal tester → install with the TestFlight app.
- [ ] **20. Android.** From that run download `klorn-android-release` → Play
      Console → Testing → Internal testing → Create release → upload the `.aab`
      (by hand this once). Then copy the **App signing key certificate SHA-256**
      from the app integrity page and give it to a session. It is public.
- [ ] **21. Personal account:** open a **closed** test the same day and add the
      testers from step 1b. The internal test does not count. After 14 days:
      Play Console → Dashboard → **Apply for production**, and answer what the
      testers said and what was changed.
- [ ] **22. Try it on both phones:** sign in (Google, Apple, email); a mail
      notification with the app closed; **Copy code** on a sign-in code mail;
      a link in a mail; the app lock; a widget; sharing a photo into Klorn; a
      purchase; deleting a throwaway account.

## Part 7 — Submit

- [ ] **23. Demo account for reviewers:** `apps/mobile/store-pack/review-notes.md`
      section 1 (about 1 hour).
- [ ] **24. Listing:** texts in `apps/mobile/store-pack/metadata.md`, privacy
      answers in `privacy-labels.md`, screenshots from
      <https://github.com/k08200/klorn/actions/workflows/mobile-store-assets.yml>.
- [ ] **25. Submit** in both consoles, with *manually release* chosen on Apple.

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
