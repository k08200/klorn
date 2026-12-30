# Founder requests that are not live for users — 2026-12-25

Working list, not a plan. One row per request: where it was decided, what is on
`main`, its switch and default, what is missing. A row leaves the list when the
request is live **and** checked as a user sees it.

## How this was checked

- **Code:** `main` at `9bc00058`. PR texts were used to find requests, not as proof.
- **Production:** read-only calls without a session to `api.klorn.ai` (server
  commit `c819b274`), 2026-12-25, about 13:40 UTC. A route behind a dark gate
  answers 404 while its switch is off for everyone.
- **Releases:** GitHub releases, and the download link on `klorn.ai/download/`.

**Not looked at:** any signed-in screen, `app.klorn.ai` (not reachable from this
session), the Mac, Windows and phone apps running, and the server's env file.
So:

- "OFF in production" = the route answered 404.
- "not visible" = the switch has no route to ask; only the code default is known.
- An open route shows that a switch reaches *someone*, not whether that is the
  founder's account or everyone.

States: **built, off** · **built, not released** · **partly built** · **not built**.

## 1. Done today

| Request | Proof |
|---|---|
| Windows 0.4.0 on the six home and download pages (en, ko, zh) | #2210 merged. All six live pages on `klorn.ai` link `desktop-win-v0.4.0`, 14:04 UTC. The file behind the ko download page is 2,749,736 bytes, SHA-256 `0001ea80…2eda9f40`, the same as the release. The new check passed on `main`. Its start after a release has not happened yet |

## 1a. Order for switching on

Nothing here is on. Each step waits for the supervisor's word.

- **A** may go on after a check on a local server with made-up mail.
- **B** goes on for the founder's account first (`cohort`).
- **C** waits, and the row says for what.

"Privacy page" means `packages/web/src/app/privacy/page.tsx`. Risks are read from
the code; "checked" means seen running.

### Ready for the next settings restart (A, checked)

Checked 2026-12-25 on a local server (own database, invented person and mail) in
the web app, switch on. With the switches off, `/me` hides the three web
features and the calendar button, and the two settings routes answer 404.

| Switch | What a user sees | What could go wrong | Founder | Proof |
|---|---|---|---|---|
| `RULES_DSL_ENABLED=on` | Settings → Lanes & rules: "Rules as text". Check, preview on recent mail, apply | A wrong rule puts new mail in the wrong lane. It asks before applying, changes lanes only, never moves, sends or deletes. Mail already sorted stays. No AI cost | no | A bad lane is refused with line and column; preview said 1 of 8 mails would change; after Apply both rules were stored and the 8 sorted mails kept their lanes. [text](switch-on-2026-12-25/rules-text.png), [confirm](switch-on-2026-12-25/rules-confirm.png) |
| `VAULT_EXPORT_ENABLED=on` | Settings → Data & privacy: "Export as markdown" | The file holds the user's own mail subjects and previews (full text only if ticked). Privacy page already says a full export exists. No AI cost. One export per 10 minutes | no | Zip downloaded with 23 notes; a second try says "Try again in 10 min". "Include mail text" was not tried. [picture](switch-on-2026-12-25/vault-export.png) |
| `NOTIFY_WAIT_DIGEST=on` | One morning notice for mail that waits for a reply, 9:00 to 12:00 local, instead of two | Sent later than today's first-tick notice; covers the same mail and names the same senders. No AI cost | no | Same mails, both ways: off gave "3 replies waiting" and "4 emails may need a follow-up"; on gave only "4 replies waiting", and a second run added none. Bell only: **no real push was sent**. [picture](switch-on-2026-12-25/reply-reminder.png) |

These were also opened at phone width in Korean and dark, except the reminder.

### Next, once a fix is live (A)

| Switch | What a user sees | What could go wrong | Founder | Proof |
|---|---|---|---|---|
| `SCHEDULING_PANEL=on` | Calendar: "Find a time" lists free slots, then drafts an event | Someone whose calendar cannot be seen is reported as unknown, not free. Nothing is saved until the user saves | no | **Two faults found, fixed in #2212:** it offered times already past, and on a phone it squeezed the calendar. Both seen fixed. Wait until #2212 is deployed (server and web). [wide](switch-on-2026-12-25/find-a-time.png), [phone](switch-on-2026-12-25/find-a-time-phone.png). Not tried with another person's calendar. The panel meant for the mail reader is built but placed on no screen |

### A, still to check

| Switch | What a user sees | What could go wrong | Founder | Proof needed |
|---|---|---|---|---|
| `SCREENER_ENABLED=true` (`on` does not work for this one) | Assistant → Approvals: a list of first-time senders, Allow or Block | A blocked address goes to SILENT, by the user's own tap. Undecided mail is sorted as today | no | **Checked, ready once the server and web carry #2229 (merged 25 Dec).** Block, the next mail and undo work. The words on the screen were untrue and named no undo: fixed in #2229. [list](switch-on-2026-12-25/screener.png), [Korean phone](switch-on-2026-12-25/screener-ko-phone.png). Rows show only an address (#2230). In the new shell the digest mail's link opens a page without this list. Not checked: a sort by the real model after undo |
| `NEXT_PUBLIC_DENSITY_V3=1` (web build, not a server restart) | A Density choice in Settings: Automatic, Compact, Comfortable. Wide windows start on Compact | Very little changes until someone picks Comfortable: Compact looks almost like today | no | **Checked, ready for the next web build (#2233 is merged), which hides the choice on touch, where it did nothing.** Seen: Mail, Home and Calendar, wide and phone, English; Settings and Home in Korean (dark) and Chinese. No page scrolls sideways. [compact](switch-on-2026-12-25/density-compact.png), [comfortable](switch-on-2026-12-25/density-comfortable.png), [setting](switch-on-2026-12-25/density-setting.png). Not checked: the Windows app |
| `NOTIFY_PUSH_PRESENTATION` | New push wording and layout on iPhone; urgent and meeting pushes are marked time-sensitive | **The morning briefing, waiting and digest pushes become silent on iPhone**: no sound, no lit screen. Someone who wakes to the briefing would miss it | one look at an iPhone | Read in code, 35 push tests pass. **Not checked on a device, so not ready.** Better for the founder's account first |

### B: the founder's account first

| Switch | What a user sees | What could go wrong | Founder | Proof needed |
|---|---|---|---|---|
| `PEOPLE_HOME` | A different Home, by person | Everyone's first screen changes; a person or mail left out | look at it | Real mailbox, web and Windows window |
| `CODE_MAIL_RING_ENABLED` | Sign-in code mail rings with "Copy code" | More rings; a mail wrongly read as a code | one sign-in | One real code mail on Mac and Windows |
| `CODE_ENTER`, `CODE_ENTER_MAC` | The code is typed into the app in front | Typed into the wrong window. Mac part needs a Mac release | one try each | Windows and Mac |
| `MAIL_AUTO_TIDY_ENABLED` | Promotions and used codes go to Trash by themselves, if the user turns it on | **Mail moved without a tap.** Limit 200 a day, restore for 30 days. The privacy page only describes moves the user starts or approves: **text first** | turns on own switch | A week on the founder's mailbox, every moved mail read, one restore |
| `SENDER_BLOCK_ENABLED` with `MAIL_SPAM_ACTIONS_ENABLED` | Block a sender in all accounts | Wanted mail leaves the inbox. Privacy page covers blocking | one block and unblock | Gmail, Outlook, iCloud, Naver |
| `LIST_UNSUBSCRIBE_ALL_PROVIDERS`, then `BULK_UNSUBSCRIBE_ENABLED` | Unsubscribe everywhere; Subscriptions page | **A request leaves Klorn** and cannot be taken back | picks 2–3 lists | One link and one mail unsubscribe per provider |
| `SMART_ACTIONS_ENABLED` | Draft reply, add to calendar, from the brief | **Sends mail**, only the text on screen after a tap. AI cost per draft | one reply, one event | Sent text equals shown text, right account |
| `JUDGE_V3_POLICY`, `JUDGE_TIME_ANCHOR` | Different lanes, at most 5 interrupts a day, "Held" mail | **Important mail may not ring.** AI cost to be measured. Current production values unknown | judges the misses | Lane test set, then a week side by side |

### C: waits

| Switch | Waits for |
|---|---|
| `GMAIL_LABEL_MODE_ENABLED` | The privacy page (#1903 was closed unmerged). It writes to Gmail without a tap |
| `AUTO_UNSUBSCRIBE_ENABLED` | The two unsubscribe steps in B running well. It sends requests without a tap |
| `NOTIFY_PUSH_QUOTE` | The privacy page: mail text would pass through Apple and Google, which it now limits to sender and subject |
| `GOOGLE_DRIVE_ENABLED` | Google verification (V2) |
| `DRIVE_ENABLED`, `KLORN_DRIVE_ENABLED`, `DRIVE_SUMMARIES_ENABLED` | Quota (P3), storage and AI cost, privacy text |
| `OUTLOOK_CALENDAR_ENABLED`, `CALDAV_CALENDAR_ENABLED`, `GENERIC_IMAP_ENABLED`, `IMAP_PRESETS_ENABLED` | The privacy page names none of them. Then B, with a real account for each |
| `SLACK_ENABLED`, `KAKAO_IMPORT_ENABLED` | The privacy page names neither. Then B |
| `DEVICE_CALENDAR_ENABLED`, `CALENDAR_RSVP_ENABLED` | A phone release. No web screen uses the second one |
| `NAVER_LOGIN_ENABLED` | **Founder step:** Naver console |
| `KLORN_MAILBOX_ENABLED` | Vendor confirmation (FA-1), privacy text |
| `MCP_WRITE_TOOLS_ENABLED`, `MCP_OAUTH_ENABLED` | Privacy text for agents that write; then B |
| `TEAMS_ENABLED`, `TEAM_MODE_ENABLED` | After launch by decision; plan and price |
| Windows `windowChrome`, `toastActions` | A check on a real Windows PC, then a Windows release |

The other rows of §3 are not switches: they are not built or only partly built.

### Faults seen on the way

- **Live now:** the privacy page does not name Microsoft/Outlook or iCloud, but
  both kinds of mail account can be connected in production. It names Google and
  Naver only. This needs a text change, whatever is switched on next (#2213).
- The bell shows a briefing notice with raw `**` marks (#2214).

## 2. Built, off

### Home and mail

| Request | Decided | What exists | Switch, default | Missing |
|---|---|---|---|---|
| People-first Home (design v10) | #2106 | Web and Windows screens, API | `PEOPLE_HOME`, off. OFF in production | Check with a real mailbox and in the Windows window; flip. No Mac or phone version |
| Promotions and used sign-in codes leave the mailbox by themselves | `docs/superpowers/plans/2026-12-24-mail-auto-tidy.md` (2026-12-23) | Server job, settings panel, restore | `MAIL_AUTO_TIDY_ENABLED`, off. OFF in production. Each user also turns it on | Flip |
| A sign-in code mail rings, with "Copy code" | same plan, §0 | Server, Mac, Windows, web `/code` | `CODE_MAIL_RING_ENABLED`, off, not visible | Confirm the production value; flip |
| Enter the code into the app in front | same plan, follow-up work | Server, Windows; the Mac part is after the last Mac release | `CODE_ENTER` and `CODE_ENTER_MAC`, off. OFF in production | Mac release; flip |
| Block a sender, in all accounts | `docs/design/mail-cleanup-actions.md`, LOCKED 2026-11-28, 1–4 | Server, web, Mac, phone code | `SENDER_BLOCK_ENABLED`, off. OFF in production (it, or a switch it depends on) | Flip |
| Unsubscribe for every mail provider | same, 5 and 11 | Server, web, Mac | `LIST_UNSUBSCRIBE_ALL_PROVIDERS`, off. OFF in production | Flip |
| Subscriptions page (unsubscribe in bulk) | `docs/strategy/2026-10-15-founder-roadmap.md` §1 | Server and web | `BULK_UNSUBSCRIBE_ENABLED`, off. OFF in production | Flip |
| Automatic unsubscribe for SILENT promotions | roadmap §1 | Server | `AUTO_UNSUBSCRIBE_ENABLED`, off, not visible | Decision, after per-user and per-host limits |
| Lanes written back as Gmail labels | roadmap §1–2 | Server | `GMAIL_LABEL_MODE_ENABLED`, off, not visible | The privacy page still says labels need approval (#1903 was closed unmerged); flip |
| First-contact screener | roadmap §2 | Server and web | `SCREENER_ENABLED`, off, not visible (the route asks for a session first) | Confirm the production value |
| Control mail from Telegram | roadmap §1 | Server | `TELEGRAM_CHAT_ENABLED`, off, not visible | The privacy page must name Telegram (#2213) |
| Rules, smart actions and export of a mail to a notes vault | `docs/design/rules-dsl.md` and code | Server and web settings | `RULES_DSL_ENABLED`, `SMART_ACTIONS_ENABLED`, `VAULT_EXPORT_ENABLED`, all off. OFF in production | Flip |

### What interrupts the user

None of these can be asked from outside. The defaults are from the code.

| Request | Decided | What exists | Switch, default | Missing |
|---|---|---|---|---|
| Attention Engine v3 decides the lanes, with a daily interrupt budget of 5 and "Held" mail | `docs/design/attention-engine-v3.md` §8, #1844 | Policies v3.0 to v3.5 on `main` | `JUDGE_V3_POLICY`, off; `JUDGE_V3_POLICY_VERSION`, v3.1 (v3.2 and later are opt-in). Not visible | Confirm both production values; flip decision |
| Time-aware interrupts (old news does not ring) | same | Server | `JUDGE_TIME_ANCHOR`, off, not visible | Flip decision |
| Deadline labels on mail | same; listed as "rolling out" in the Mac 0.4.80129 notes | Server, web, Mac | `DUE_HORIZON`, off, not visible | Nothing left to order; reading deadlines from real mail is not checked |
| Waiting mail gathered into one notice | code | Server | `NOTIFY_WAIT_DIGEST`, off, not visible | Flip decision |
| Better lanes: sales, risk alerts, scheduling, auto-replies, bulk mail, relayed deadlines | #1844 | Only in open PRs #2113, #2120, #2121, #2132, #2134, #2135, #2142, #2143, #2204 | none on `main` | Review and merge |

### Calendar, accounts, files

| Request | Decided | What exists | Switch, default | Missing |
|---|---|---|---|---|
| Find a time from a mail (Scheduling panel) | `docs/design/redesign-2026-12/calendar.md`, phase 3 | Server and web | `SCHEDULING_PANEL`, off. OFF in production | Flip |
| Answer an invitation | code | Server and phone code | `CALENDAR_RSVP_ENABLED`, off. OFF in production | Flip |
| Outlook calendar | unified plan (`docs/providers/unified-platform-plan.md`), V1 | Server and web | `OUTLOOK_CALENDAR_ENABLED`, off. OFF in production | Flip |
| iCloud and Naver calendars | unified plan, V1 | Server and web | `CALDAV_CALENDAR_ENABLED`, off. OFF in production | Flip |
| Calendars on the device | unified plan, V3, P4 | Server, Mac, phone code | `DEVICE_CALENDAR_ENABLED` and `VITE_DEVICE_CALENDAR`, off. OFF in production | Flip; phone release |
| Any mail host by IMAP; Daum, Yahoo, AOL, Zoho, Fastmail | unified plan, V1 | Server and web | `GENERIC_IMAP_ENABLED`, `IMAP_PRESETS_ENABLED`, off. OFF in production | Flip |
| Sign in with Naver | `docs/launch/social-login-activation.md` | Server and web | `NAVER_LOGIN_ENABLED`, off. OFF in production | Naver console step; flip |
| Klorn drive, Google Drive, file summaries | unified plan, V4, P3, P5 | Server, web, Mac | `DRIVE_ENABLED`, `KLORN_DRIVE_ENABLED`, `GOOGLE_DRIVE_ENABLED`, `DRIVE_SUMMARIES_ENABLED`, off. OFF in production | Google flip waits for verification (V2); quota (P3) |
| A Klorn mail address | unified plan, L2–L23 | Server | `KLORN_MAILBOX_ENABLED`, off. OFF in production | Vendor confirmation (FA-1); flip |
| Agents may write (mark read, set lane, draft); sign-in for agents | unified plan, L25–L30 | Server | `MCP_WRITE_TOOLS_ENABLED`, `MCP_OAUTH_ENABLED`, off. OFF in production | Flip; then the public registry listing (L31, not done) |
| Slack, read and judge only | `docs/providers/slack.md`, 2026-11-12 | Server and web settings | `SLACK_ENABLED`, off. OFF in production | Flip |
| KakaoTalk chat import | `docs/providers/kakaotalk-import.md` | Server and web settings | `KAKAO_IMPORT_ENABLED`, off. OFF in production | Flip |

### Company

| Request | Decided | What exists | Switch, default | Missing |
|---|---|---|---|---|
| Company edition with seats | `docs/design/team-mode-v3.md`, unified plan P1 | Server and web | `TEAMS_ENABLED`, off. OFF in production | After launch by decision; audit-log window to confirm |
| See colleagues' free time, pick a slot | team mode, P1–P2 | Server and web | `TEAM_MODE_ENABLED`, off, not visible | Confirm the production value |

## 3. Redesign 2026-12: decided defaults that a user does not get

Decided in `docs/design/redesign-2026-12/README.md` §2 and §2.1 (2026-12-15).

| Request | State | What exists | Switch, default | Missing |
|---|---|---|---|---|
| F2: one-line rows by default on wide web and Windows | built, off | Web code and a settings row | `NEXT_PUBLIC_DENSITY_V3`, off (build-time) | Set it in the web build. The Mac has its own density |
| F4: Windows title bar with search, Mica, Snap Layouts | built, off | Windows 0.4 | `windowChrome`, `system` | Snap Layouts check, then the default. No settings screen; only the JSON file |
| Windows toast buttons: Later / Done, Join / Snooze | built, off | Windows 0.4 | `toastActions`, `false` | Same: only the JSON file |
| F3: change the Quick Ask keys, test button | partly built | On/off in settings; the Mac can change the keys, Windows only in the JSON file | none | Key picker on Windows; test button on both |
| Undo send: choose 5, 10, 20 or 30 seconds | partly built | 10 seconds works by default; the server stores a choice | `MAIL_V3` | The setting on every client |
| Meeting alerts: Prep at 10 minutes, Join at 1 minute | partly built | Mac: one alert at 10 minutes. Server: one at 60 minutes | `PROACTIVE_MEETING_PREP_MIN`, 60 | The second alert; the server time |
| Reply from a Mac alert, saved as a draft | partly built | "Reply" opens the composer | none | Typing in the alert itself |
| Open compose in its own window on Windows | partly built | A mail can open in its own window; compose cannot | none | Compose window; a reader layout for the pop-out |
| Reading pane off (web, Windows) | not built | – | – | All |
| Switches for Summary and Suggested replies | not built | – | – | All |
| Account filter keys (⌃⌘1–5, Ctrl+Alt+1–5) | not built | On the Mac ⌃⌘1–5 moves a mail to a lane | – | All; the Mac keys clash |
| Mac menu-bar icon, opt-in | not built | – | – | All |

## 4. Phone app

Nothing is in a store: the release workflow has never run.

| Request | Decided | What exists | Switch, default | Missing |
|---|---|---|---|---|
| iPhone and Android app in the stores | `docs/launch/founder-store-steps.md`, `docs/launch/mobile-readiness-2026-12-24.md` | App and release workflow | – | **Founder steps:** store accounts, signing and push values, 12 GitHub secrets |
| In-app purchase | `packages/web/src/lib/pricing.ts` | Code | RevenueCat keys, empty | **Founder step:** keys and store products |
| First run, chat history and send, archive and delete, block, event edit, calendar grid, profile, customer replies | `docs/design/mobile-v2-plan.md` | Phone code | `VITE_FIRST_RUN`, `VITE_CHAT_HISTORY`, `VITE_CHAT_SEND`, `VITE_MAILBOX_ACTIONS`, `VITE_SPAM_BLOCK`, `VITE_EVENT_EDIT`, `VITE_CALENDAR_GRID`, `VITE_PROFILE_DATA`, `VITE_CUSTOMER_REPLIES`, all off | Choose the set for the first store build |

## 5. Partly built or not built

| Request | Decided | State | What exists | Missing |
|---|---|---|---|---|
| Klorn books appointments by itself, with 12 rules | #1844, LOCKED 2026-12-01 | not built | Reply consent per person is built; no booking code found | All, then its own flip |
| Higher tier "Max" | `docs/design/pricing-tiers.md`, 2026-11 | not built | Free, Pro, Team, Enterprise in `billing/stripe.ts` | Plan, price, checkout |
| Usage allowance instead of hard walls | same, PR5 | not built | Document only | All |
| CRM | roadmap §1, §2 item 6 | not built | – | All |
| OneDrive | unified plan, D6 | not built | Listed as unsupported in `drive/providers/unsupported.ts` | All |
| Topic labels (a second axis, never a lane) | roadmap §3 | not built | – | Vocabulary first |
| Save attachments to a drive | roadmap §1 | not built | – | After the drive flip |
| Ask an agent what was decided in Klorn chat (`search_assistant_history`) | roadmap §3 | not built | – | All |
| Blog in the site's languages | roadmap §1 | partly built | English posts; Korean has only an index page | Translations |
| Founder photo and note on the site | `docs/design/productization-plan.md` FD-9 | not built | Not on the en or ko home page | **Founder step:** photo and text |
| Signed Windows installer | `apps/desktop-win/README.md` | not built | Windows warns on first run | **Founder step:** certificate |

## 6. Merged, waiting for a release or a deploy

- **Server** (production is at `c819b274`): #2171, #2196, #2197,
  #2199, #2200, #2202, #2203. The web part of a change deploys from `main`
  on its own.
- **Mac** (last release `desktop-v0.4.80129`): #2166, #2173, #2193.
- **Phone:** everything, see §4.

## 7. Found open, so not listed above

Open for at least one account in production: Mail v2 and v3, the new shell,
mail clean-up, chat mail actions, new onboarding, new compose, keyboard triage,
the due digest, Outlook mail, iCloud mail, Naver mail, Apple sign-in. **Still to
confirm by someone signed in as an ordinary user: that each one is on for
everyone.** The Mac notes of 2026-12-23 say the sidebar, the clean-up actions and
the deadline labels were still rolling out.
