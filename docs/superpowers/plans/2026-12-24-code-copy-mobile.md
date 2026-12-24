# T6: "Copy code" from the notification, iOS and Android

Date: 2026-12-24. Status: plan, no code. Parent spec:
`2026-12-24-mail-auto-tidy.md` §5 and §7 (T6). Code starts when T3 (server
contract) is on `main`; nothing merges during the Oracle freeze.

## 1. What the user gets

A verification mail rings as "Verification email", with no digits. Long-press
(iOS) or expand (Android), tap **Copy code**: Klorn opens after unlock, copies
the code, and shows "Code copied. It leaves the clipboard in 60 seconds."
Tapping the notification itself opens the mail, as today.

If the code cannot be read (expired, already gone, no network), nothing is
copied, the toast says which, and the mail opens when there is one.

## 2. One change from the brief: JS fetches, native only writes

The brief puts the request in `AppDelegate.swift`. The plan is instead:

1. The native button opens the app and passes the action id (this is how every
   existing button works).
2. The app's JS calls the code endpoint with the client it already has.
3. JS hands the code to a tiny native plugin that writes the clipboard.

Reasons: the session token is owned by JS, in secure storage, and refresh,
sign-out and app lock live there too. A native request would need a second
reader of that token on both platforms. Copy needs an unlock and the app in
front anyway (Android only lets a focused app write reliably, and shows its own
"copied" notice), so a background request saves nothing.

Cost: on a cold start the copy waits for the web view to load. Measured in §6.

## 3. What T3 must provide

| Need | Why |
|---|---|
| `kind: "code"` and `codeRef` (`[A-Za-z0-9_-]{1,128}`) as top-level APNs keys and FCM `data` keys | the existing id validator accepts exactly this |
| `aps.category = "KLORN_PUSH_CODE"`, added to `ApnsMailCategory` | selects the iOS buttons |
| `codeExpiresAt` (epoch ms, string) | do not post, or offer the button on, a dead code. Today a data push counts as stale only after 15 minutes, longer than the 10-minute code |
| `emailId` / `route` stay on the push | the plain tap and the failure path open the mail |
| `GET …/verification-codes/:codeRef` → `{ code }`; **404** for expired, foreign or unknown alike; session auth; `Cache-Control: no-store` | one failure answer, no probing |
| Android: a code push goes out data-only | a notification-block message is drawn by the OS, with no buttons |

The last row depends on `ANDROID_DATA_PUSH_ENABLED`. **While that flag is off,
Android users get the notification without "Copy code".** iOS does not need it.

Safe to ship in either order: an old app ignores the new keys and an unknown
category just shows no buttons; a new app without T3 never sees `kind: "code"`.

## 4. Files

| File (`apps/mobile/`) | Change |
|---|---|
| `ios/App/App/AppDelegate.swift` | category `KLORN_PUSH_CODE`: Copy code (`KLORN_COPY_CODE`, `.authenticationRequired` + `.foreground`) and Done; titles in 7 languages |
| `ios/App/App/KlornClipboardPlugin.swift` (new, plus its `project.pbxproj` entry) | `copySecret(text, seconds)`: `UIPasteboard.general.setItems` with `.expirationDate` and `.localOnly` |
| `ios/App/App/ShellBridgeViewController.swift` | register the plugin |
| `android/…/push/KlornPushPayload.java` | parse `kind`, `codeRef`, `codeExpiresAt`; category `KLORN_PUSH_CODE`; drop when expired |
| `android/…/push/KlornMessagingService.java` | buttons Copy code, Done; `setTimeoutAfter` the remaining life so a dead code leaves the tray |
| `android/…/clipboard/KlornClipboardPlugin.java` (new), `MainActivity.java` | write the clip with `android.content.extra.IS_SENSITIVE`; register |
| `src/push/route.ts`, `src/push/android.ts` | action id, `copyCode` intent, the JS twin of the payload rules |
| `src/push/PushLayer.tsx` | run the intent; the in-app banner gets a Copy code button too |
| `src/platform/secret-clipboard.ts` (new), `src/platform/local-notify.ts` | plugin wrapper; saved button label |
| `src/api/endpoints.ts`, `src/i18n/locales/*.ts` | the request; strings in 7 languages |

`src/api/wire.ts` belongs to the calendar-chat session: the response type comes
from `@klorn/contract`, so that file is not touched.

## 5. Rules

- The code is never in a payload, an intent extra, a log line, app storage, the
  URL, or a toast. It lives in one local variable between response and clipboard.
- With app lock on, the request waits until the lock is passed.
- One request per tap; a second tap while one runs does nothing.
- Copying does not mark the mail done or read.
- 60-second expiry: **iOS** enforces it in the system. **Android has no such
  API.** The app clears the clip after 60 s only if it is still ours and Klorn
  is in front; an app in the background may not read the clipboard, and clearing
  blind could wipe something the user copied since. Then only the sensitive mark
  applies (Android 13+ hides the preview). The Android toast therefore says
  "Code copied", without promising 60 seconds.

## 6. Tests and checks

| Check | Where | Runs in CI |
|---|---|---|
| Payload: valid, bad ref, expired, missing expiry, `kind: "code"` without a ref (falls back to a plain mail) | `route.test.ts`, `android.test.ts`, `KlornPushPayloadTest.java`, same cases on both sides | yes |
| Intent: success, 404, offline, double tap, app lock on; the code is absent from every toast and log | vitest with a fake clipboard | yes |
| Action ids and categories identical in contract, Swift, Java and TS | vitest that reads the source files | yes |
| Labels exist in all 7 languages, in the app and natively | same test | yes |
| Compile: iOS simulator build, Android `testDebugUnitTest assembleDebug` | `mobile.yml` | yes |
| In-app banner button ≥ 44px, AA contrast | Playwright | yes |
| Android emulator: post the parsed push, tap, read the clip and its sensitive flag | by hand, needs an emulator | no |
| iOS simulator: `xcrun simctl push` with a sample payload, tap, paste within and after 60 s | by hand, needs a Mac | no |
| Real push on real phones, cold start under 3 s to "copied" | founder's device test, needs the push keys | no |

The three manual rows cannot run in this cloud session: it has no Mac, and
whether an Android emulator can run here is untested. They stay open on the PR
until someone runs them.

## 7. Order and size

1. T3 merges. 2. One PR for both platforms, no auto-merge. 3. Manual rows.

It adds native code, so it reaches users only through a store build. It is not
in 1.0.0 unless the founder holds the release for it; the recommendation is
1.0.1, so that the first release does not wait on T1–T3.

## 8. Decisions needed

1. JS fetch instead of native fetch (§2): recommended.
2. Android's 60-second limit is best effort (§5): accept, or drop it there.
3. `ANDROID_DATA_PUSH_ENABLED` on before this ships (§3): founder's flag.
4. 1.0.1 rather than 1.0.0 (§7).
