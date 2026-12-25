# Mobile store setup — the founder's part (iOS App Store + Google Play)

The code side (the app, CI, signing and upload workflows) is in this repo.
Everything below needs your Apple / Google accounts and can only be done by you.
Do it in this order; each step says what to paste where. When a step is done,
the `Mobile Release` workflow picks it up on the next `mobile-v*` tag.

Where secrets go: GitHub → k08200/klorn → Settings → Secrets and variables →
Actions → **New repository secret**. Names must match exactly. Server
settings go to Render → `klorn-api` → Environment.

Before you start (some take days): App Store Connect → **Agreements, Tax, and
Banking** → sign the **Paid Apps** agreement and fill in banking and tax
(subscriptions cannot be sold or tested without it). A personal Google Play
account must run a closed test with 12 testers for 14 days before production —
start that as soon as the first build is on a track.

---

## iOS (App Store)

### 1. App IDs, App Group and app record (~15 min)

1. https://developer.apple.com/account → **Certificates, Identifiers & Profiles**
   → Identifiers → check that **`ai.klorn.app`** exists (App IDs). If not: `+` →
   App IDs → App → Bundle ID *Explicit* `ai.klorn.app`. Enable **Push
   Notifications** and **Sign in with Apple**. Save.
2. Identifiers → `+` → **App Groups** → `group.ai.klorn.app`. The app, the home
   screen widget and the share sheet hand data to each other through it.
3. The release is three bundles, and each needs its own App ID:

   | App ID | What it is | Capabilities |
   |---|---|---|
   | `ai.klorn.app` | the app | Push Notifications, Sign in with Apple, App Groups |
   | `ai.klorn.app.widgets` | home screen widget (`KlornWidgets`) | App Groups |
   | `ai.klorn.app.share` | share sheet (`KlornShare`) | App Groups |

   Create the two extension IDs the same way (*Explicit*). On **each** of the
   three, App Groups → Configure → tick `group.ai.klorn.app` → Save. Automatic
   signing may register some of this by itself; doing it first removes one
   cause of a failed first archive.
4. https://appstoreconnect.apple.com → My Apps → `+` → **New App**:
   platform iOS, name **Klorn**, primary language Korean or English,
   bundle id `ai.klorn.app`, SKU `klorn-ios`, access *Full*.

### 2. App Store Connect API key (~5 min) → 4 GitHub secrets

1. App Store Connect → **Users and Access** → **Integrations** → **App Store
   Connect API** → Team Keys → `+` → name `GitHub CI`, access **Admin** →
   Generate. The workflow signs with Apple's cloud-managed distribution
   certificate, and developers report that App Manager keys fail there with
   "Cloud signing permission error"
   (https://developer.apple.com/forums/thread/698117). An Admin key is
   powerful: keep the `.p8` only in the GitHub secret and a password manager.
2. Download the `.p8` file (it can be downloaded only once). Note the **Key ID**
   and the **Issuer ID** shown above the list.
3. Your **Team ID**: developer.apple.com/account → Membership details.
4. GitHub secrets:

| Secret | Value |
|---|---|
| `APPLE_TEAM_ID` | the 10-character Team ID |
| `ASC_KEY_ID` | Key ID |
| `ASC_ISSUER_ID` | Issuer ID |
| `ASC_KEY_P8_BASE64` | `base64 -i AuthKey_XXXX.p8 \| pbcopy` on a Mac, then paste |

### 3. Push (APNs) for the API (~5 min)

developer.apple.com → Keys → `+` → enable **Apple Push Notifications service
(APNs)** → download the `.p8`. On Render (`klorn-api` → Environment):
`APNS_KEY_P8` (file contents), `APNS_KEY_ID`, `APNS_TEAM_ID`,
`APNS_BUNDLE_ID=ai.klorn.app`, `APNS_PRODUCTION=true`.

### 4. Sign in with Apple on the server (~15 min, required for review)

Apple Guideline 4.8: an app that offers Google sign-in must offer Sign in with
Apple. Follow `docs/launch/social-login-activation.md` (Services ID, key,
Return URL), then on Render set `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`,
`APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `APPLE_REDIRECT_URI` and
`APPLE_LOGIN_ENABLED=true`. The app shows the Apple button by itself.

### 5. Store listing (~1 h, can wait until the first TestFlight build works)

App Store Connect → the app → fill from `apps/mobile/store-pack/metadata.md`,
privacy answers from `apps/mobile/store-pack/privacy-labels.md`, demo account
per `apps/mobile/store-pack/review-notes.md` §1. Screenshots: GitHub → Actions →
**Mobile Store Assets** → Run workflow → download `klorn-store-assets`
(`ios-6.9/`, `ipad-13/`, each in `ko/` and `en/`). Then **Add for Review** →
**Submit**.

---

## Android (Google Play)

### 1. Play Console app (~15 min)

https://play.google.com/console → **Create app** → name Klorn, app, free.
Complete the dashboard's *Set up your app* tasks (privacy policy URL
`https://klorn.ai/privacy/`, app access with the demo account, ads: no,
content rating, target audience, data safety per `privacy-labels.md`).

### 2. Upload keystore (~5 min, on any machine with Java) → 4 GitHub secrets

```bash
keytool -genkeypair -v -keystore klorn-upload.jks -alias klorn-upload \
  -keyalg RSA -keysize 4096 -validity 10000
base64 -i klorn-upload.jks | pbcopy   # macOS; Linux: base64 -w0 klorn-upload.jks
```

Keep `klorn-upload.jks` and its passwords somewhere safe (a password manager).

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the base64 output |
| `ANDROID_KEYSTORE_PASSWORD` | keystore password |
| `ANDROID_KEY_ALIAS` | `klorn-upload` |
| `ANDROID_KEY_PASSWORD` | key password |

### 3. Service account for uploads (~10 min) → 1 GitHub secret

1. Google Cloud console (any project you own) → IAM → Service accounts → Create
   → no roles → Keys → Add key → JSON → download.
2. Play Console → **Users and permissions** → Invite new users → the service
   account's email → app permissions for Klorn: *Release to testing tracks*
   and *Manage testing tracks* (or *Release manager*).
3. GitHub secret `PLAY_SERVICE_ACCOUNT_JSON` = the whole JSON file contents.

### 4. The first upload is manual (Google's rule)

Download the `klorn-android-release` artifact from the first `Mobile Release`
run (or run `./gradlew bundleRelease` locally with the keystore) and upload the
`.aab` once in Play Console → Testing → Internal testing → Create release.
Every later release is uploaded by the workflow.

Then Play Console → Setup → **App integrity** → copy the **App signing key
certificate SHA-256** and hand it over (or add it to
`website/.well-known/assetlinks.json`), so verified App Links work in the
release build. Store listing graphics are in the same `klorn-store-assets`
artifact: `play-phone/`, `play-tablet-7/`, `play-tablet-10/` (`ko/`, `en/`),
`play/feature-graphic-{ko,en}.jpg`, `play/icon-512.png`.

### 5. Push (FCM) for Android

Firebase console → project → add Android app `ai.klorn.app` → download
`google-services.json` → GitHub secret `ANDROID_GOOGLE_SERVICES_JSON_BASE64`
(base64 of the file). Firebase → Project settings → Service accounts →
Generate key → Render env `FIREBASE_SERVICE_ACCOUNT` (whole JSON).

Optional, later: Android notification buttons (In 1 hour · Done · Review).
The app posts them itself from FCM data-only messages, which the server sends
only while Render env `ANDROID_DATA_PUSH_ENABLED=true` (OFF by default; needs
the `20261017010000_device_push_data_messages` migration, which `start.sh`
applies). Only devices on a build that registered `dataMessages: true` are
switched; everyone else keeps today's notification messages. Turn it on after
checking on one real Android phone that a mail push shows the three buttons
with the app closed.

---

## Subscriptions (both platforms)

1. App Store Connect → the app → Subscriptions → a group with the Pro
   product(s). Play Console → Monetize → Subscriptions → the matching
   subscription and base plan.
2. RevenueCat → import both products, one entitlement, and a **current
   offering** whose first package is what "Subscribe" buys.
3. RevenueCat → Integrations → Webhooks → URL
   `https://api.klorn.ai/api/webhook/revenuecat`, Authorization header = a long
   random value; the same value on Render as `REVENUECAT_WEBHOOK_AUTH`.

## In-app purchase keys (both platforms) → 2 GitHub secrets

RevenueCat → Project → **API keys** → the public SDK key of each app. They are
read when the release workflow runs `npm run build` (`mobile-release.yml`,
"Build the app and sync" steps):

| Secret | Value |
|---|---|
| `VITE_REVENUECAT_IOS_KEY` | the iOS app's public SDK key (`appl_…`) |
| `VITE_REVENUECAT_ANDROID_KEY` | the Android app's public SDK key (`goog_…`) |

They are public keys, so a repository **variable** with the same name works
too (a secret wins when both exist). Unset or empty = that platform's build
ships with in-app purchase **off** (the run prints a notice): Plans shows the
plan only and offers nothing to buy — then also leave Purchase History out of
the App Privacy / Data safety answers for that build
(`apps/mobile/store-pack/privacy-labels.md`).

---

## Server switches (Render → `klorn-api` → Environment)

| Variable | When |
|---|---|
| `MANUAL_SEND_RECEIPTS_ENABLED=true` | Now. Mail sent from the apps and the web leaves a SendReceipt (payload hash); the table and its migration are already in production. |
| `MOBILE_PURCHASES_ENABLED` | Off until Pro is to be sold in the app. `cohort` = only the accounts in `ROLLOUT_COHORT_USER_IDS` (try a sandbox purchase first), `true` = everyone. Needs the keys in the build, the approved product and `REVENUECAT_WEBHOOK_AUTH`. Once someone has bought, do not switch it off: Restore and Manage would disappear from the app (the store's own subscription page still works). |
| `ANDROID_DATA_PUSH_ENABLED=true` | After one real Android phone shows the three notification buttons with the app closed (Android §5). |

## Releasing

```bash
git tag mobile-v1.0.0 && git push origin mobile-v1.0.0
```

The run uploads to TestFlight and the Play internal track. Testers install from
TestFlight / the Play internal-testing link; when it looks right, submit for
review from each console (App Store: the build → Submit for Review; Play:
promote internal → production).
