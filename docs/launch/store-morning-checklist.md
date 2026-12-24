# Store release — founder's morning checklist

Written 2026-12-23. Only what needs your accounts. Click paths and exact
secret names: [`mobile-store-setup.md`](mobile-store-setup.md). Full order to
submission: `apps/mobile/store-pack/submission-checklist.md`.

**Where things stand.** The app is ready for a first test build. The
`Mobile Release` workflow has never run, so nobody knows yet which keys are
already set: tick those off first in GitHub → Settings → Secrets and variables
→ Actions. Sign in with Apple and sign-up are on in production (checked
2026-12-23).

**Hold until the API has moved to Oracle** (the supervisor session announces
it): changing server keys, merging, the release build, submitting for review.
Parts 1 and 2 are safe to do now.

## 1. Start first — these have waiting time

- [ ] **Apple Developer Program** is active. App Store Connect → Agreements,
      Tax, and Banking: sign **Paid Apps**, fill in bank and tax. (Only needed
      to sell Pro; a free-only first version can go without it.)
- [ ] **Google Play Console** account exists. Check its type and creation date:
      a **personal** account created after 2023-11-13 needs a **closed test
      with 12 testers opted in for 14 days in a row** before it can ask for
      production
      ([Google's rule](https://support.google.com/googleplay/android-developer/answer/14151465)).
      If that is you, collect 12+ Google account addresses today. The internal
      track does not count; it must be a closed test.
- [ ] Decide: **Pro in the first version, or free only?** Free only skips
      part 4 and the Paid Apps agreement. Then use the "free to use" wording in
      `apps/mobile/store-pack/metadata.md`.

## 2. Keys for the build → GitHub secrets

- [ ] Apple: three App IDs (`ai.klorn.app`, `.widgets`, `.share`), the App
      Group `group.ai.klorn.app` on all three, and the app record.
- [ ] Apple API key with **Admin** access → `APPLE_TEAM_ID`, `ASC_KEY_ID`,
      `ASC_ISSUER_ID`, `ASC_KEY_P8_BASE64`.
- [ ] Android upload key → `ANDROID_KEYSTORE_BASE64`,
      `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
      Keep the `.jks` file and passwords in a password manager.
- [ ] Play service account → `PLAY_SERVICE_ACCOUNT_JSON`.
- [ ] Firebase Android app → `ANDROID_GOOGLE_SERVICES_JSON_BASE64`. Without it
      the Android app has no push.

## 3. Keys for push → the API server, after the move

Set these where the API runs by then (on the Oracle VM: `/opt/klorn/api.env`,
see `docs/deploy/oracle-cloud.md`), not on Render during the test period.

- [ ] iPhone: `APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`,
      `APNS_BUNDLE_ID=ai.klorn.app`, `APNS_PRODUCTION=true`.
- [ ] Android: `FIREBASE_SERVICE_ACCOUNT`.

## 4. Pro subscription (skip for a free-only first version)

- [ ] The same Pro subscription in App Store Connect and Play Console.
- [ ] RevenueCat: both products, one entitlement, a **current** offering.
- [ ] RevenueCat public keys → GitHub `VITE_REVENUECAT_IOS_KEY`,
      `VITE_REVENUECAT_ANDROID_KEY`.
- [ ] After the move: RevenueCat webhook
      `https://api.klorn.ai/api/webhook/revenuecat`, and the same Authorization
      value as `REVENUECAT_WEBHOOK_AUTH` on the server.

## 5. First build — after the move is announced

- [ ] GitHub → Actions → **Mobile Release** → Run workflow → version `1.0.0`.
      It reaches testers only, never the public stores. A platform whose keys
      are missing is skipped with a notice.
- [ ] iPhone: install it from TestFlight.
- [ ] Android: download `klorn-android-release` from the run and upload the
      `.aab` by hand once (Play Console → Internal testing). Google requires
      this for a new app. Send the **App signing key SHA-256** (App integrity)
      to a session, so verified links work.
- [ ] If the 12-tester rule applies: open the closed test the same day.

## 6. On real phones, then submit

- [ ] One iPhone and one Android phone: sign in (Google, Apple, email), a push
      with the app closed, send one mail to yourself, share a photo into Klorn,
      delete a throwaway account.
- [ ] Demo account for the reviewers (`store-pack/review-notes.md` §1).
- [ ] Listing text, privacy answers and screenshots, then submit both stores.
