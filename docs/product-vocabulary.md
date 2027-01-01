# Product vocabulary

The words Klorn's UI is allowed to use, and what each one means. Written down
because "inbox" was being read three different ways — a page, an account, and
the tier board — and nothing in the repo said which was correct.

Founder decision (2026-08-04): **"inbox" means a connected mail account.** It
never names a screen.

Updated 2026-08-23: the tier list below was stale at four (PUSH/QUEUE/SILENT/AUTO)
while the schema had moved to five lanes. Realigned to the schema.

Updated 2026-09-30: added **Key permission** and **Agent activity** (step A3 of
`providers/unified-platform-plan.md`), the two nouns of the MCP write-tools UI.

Updated 2026-12-22: **Today** is now called **Home** (홈 / 首页) on screen
(founder's decision): it holds more than the day, and "Today" is also the
agenda's heading and the calendar's button. Route, flag and code names keep
`today`. Web first; the mobile and Mac apps follow.

Updated 2026-10-02: Home is **Today** and the approval surface is **Approvals**
(formerly "Decision queue"); the Firewall board screen is retired as a
user-facing term. Added **Today**, **Assistant**, **Files**, **SourceBadge**.
See `design/productization-plan.md`.

Updated 2026-10-09: **Today** exists at `/today` behind `UNIFIED_HOME` (P6).

Updated 2026-10-09: the **Assistant** hub exists at `/assistant/*` behind
`UNIFIED_HOME` (P7): `/assistant/approvals`, `/assistant/briefing`,
`/assistant/activity` (the Receipt) and `/assistant/chat`. With the flag on,
`/inbox`, `/briefing` and `/inbox/receipt` hand over to those pages; with it
off the hub routes hand back and the legacy pages are unchanged. With
`MAIL_V2` on as well, `/inbox/firewall` hands over to `/email` (the lane view
lives in Mail). Added **Activity**.

Updated 2026-10-14: added **Klorn Drive**, the noun of the Mac app's import
(step D7 of `providers/unified-platform-plan.md`).

Updated 2026-10-15: added **Subscriptions** (Mail → Subscriptions, the
per-sender bulk unsubscriber) behind `BULK_UNSUBSCRIBE_ENABLED` (default OFF).

Updated 2026-10-23: **Klorn Drive** now also appears on the web, on /files
(D3's web UI step: upload, new folder, rename, move, delete), only while the
drive answers for the person. Localized as on the Mac: "Klorn 드라이브" (ko),
"Klorn ドライブ" (ja), "Klorn 云盘" (zh); "Klorn Drive" in en, de, es and fr.

Updated 2026-12-30: added **Profile photo** (behind `PROFILE_PHOTOS_ENABLED`,
default OFF; `design/profile-photos.md`).

Updated 2026-12-31: added **Coupons to use** (behind `COUPON_KEEP_ENABLED`) and
**Bills higher than usual** (behind `BILL_COMPARE_ENABLED`), both default OFF.

Updated 2026-12-31: added **Checklist** (behind `CHECKLIST_ENABLED`, default OFF;
`design/checklist.md`).

## The nouns

| Term | Means | Where it appears | Never means |
|---|---|---|---|
| **inbox** | One connected mail account (a Gmail account, a Naver IMAP account). A user can have several. | Settings → "Accounts & sources" (today: "Connected inboxes"), the source badge on each row, the account facet on Mail (no account switcher — FD-2) | A screen. Not Today, not Approvals, not the lane view. |
| **Home** (formerly **Today**) | The home surface: mail by lane across all connected accounts, the merged calendar, recent files, and an assistant strip. | Sidebar nav (first item), the app's landing view | A mail list or an approval list. Lives at `/today` behind `UNIFIED_HOME` (default OFF, P6); while the flag is off `/inbox` is still home. |
| **Assistant** | The nav section holding chat, **Approvals**, Briefing and Receipt (shown as **Activity**). Lives at `/assistant/*` behind `UNIFIED_HOME` (default OFF, P7). In Korean it is **비서** (formerly 도우미), drawn as a clipboard with a tick — never the sparkle. | Sidebar nav; a tab row on phones | A lane or an agent mode. |
| **Approvals** | The list of things waiting for the user's approval. Formerly the **Decision queue**. | Under Assistant | A mail list. Nothing lands here unless it needs a decision. With `UNIFIED_HOME` on it is `/assistant/approvals` (P7) and `/inbox` hands over to it; the screener's new senders and open commitments sit on the same page as secondary lists. With the flag off `/inbox` is still the legacy page (formerly the "Decision queue"), and its sidebar, tab and palette labels already read "Approvals". New copy uses "Approvals". |
| **Files** | Documents from connected drive sources. | Sidebar nav, only when a drive source is enabled | Mail attachments. |
| **Klorn Drive** | The person's own file storage in Klorn (D3). It holds only what the person uploads or imports; an import (D7) copies the files they pick, once. Its files and folders are the only ones Klorn lets the person rename, move or delete; a delete is permanent (no trash). | Mac: File › "Import to Klorn Drive…" and Settings › Accounts; web: /files ("Upload files", "New folder", a row's "More actions", the "X of Y used" line). Only while the drive is on | A view of iCloud Drive, MYBOX or any other service, or a sync: nothing appears there that the person did not put there, and a later change in that service is not reflected. Never Google Drive or another connected source, whose files stay read-only (V4). |
| **Google Drive** | A Google account linked for its Drive files (D5), picked files only: the person picks files in the Google Picker, and Klorn lists and searches them (and summarises them, from D5d). Klorn never changes them, sees no folder contents, and adds nothing the person did not pick. | /files: "Connect Google Drive" and "Add from Google Drive", only while Google Drive is on | **Klorn Drive**, a sync of the whole Google Drive, or the Gmail / Calendar connection: linking or disconnecting Google Drive changes neither. |
| **SourceBadge** (source) | The small monochrome glyph showing which connected account a row or event came from. | Every mail row and calendar event | A lane or a category. |
| **Firewall board** | Internal-docs term for the lane classification view. The separate screen is **retired as a user-facing term**: lanes are Mail's primary filter (PUSH / MEETING / QUEUE / INFO / SILENT). `/inbox/firewall` and the desktop tier columns persist in code until migration. | Internal docs only | A place to read mail, and never user-facing copy. |
| **Receipt** / **Activity** | The record of what Klorn did and decided today, after the fact. "Receipt" is the concept and the legacy page; the hub page that shows it is labelled **Activity**. | `/assistant/activity` with `UNIFIED_HOME` on (P7); `/inbox/receipt` with it off | Something to act on. It is history; Undo takes an action back right away where Klorn has an inverse (a mail marked read, an event it added) and is not offered otherwise (a sent mail). |
| **Mail** | The actual message list and reading view; lanes are its primary filter. | `/email`, desktop reading pane | Approvals. |
| **Subscriptions** | The senders that mail the user through a list (newsletters, mailing lists), one row per sender **and** connected account, with "Unsubscribe" and "Unsubscribe and archive". Nothing is unsubscribed until the user clicks. | Mail → Subscriptions (`/email/subscriptions`), reached from Mail's header; exists only while `BULK_UNSUBSCRIBE_ENABLED` is on (default OFF) | The user's Klorn plan or billing (that is **Plan and billing**), a lane, or the automatic one-click unsubscribe of SILENT promo mail (`AUTO_UNSUBSCRIBE_ENABLED`). |
| **Connected app(s)** | An outside AI app (Claude or ChatGPT) that can use Klorn because the user signed in to Klorn from that app and approved it. The user ends its access with **Disconnect**. | Settings → Integrations → "Connected apps", only while MCP OAuth is on (default OFF); the notice "{app} is now connected to Klorn" | An **MCP API key** (a key the user copies into a client, which is **revoked**), or a connected mail account, calendar or drive. Disconnecting an app never deletes what it already read. |
| **Key permission** | What an MCP API key may do: **Read only** (the default) or **Read and write**. Read and write lets an external agent mark mail as read and change lanes; it never allows send, delete or forward. Offered only while write tools are switched on. | Settings → "MCP API keys": the choice when creating a key, and a label on each key | Agent mode (`SHADOW` / `SUGGEST` / `AUTO`). A key's permission is about which tools an *external* agent may call; it says nothing about how much Klorn's own agent does without asking. |
| **Agent activity** | The history of write actions an external agent took through one MCP API key or connected app: when, what, and how it ended (Done / Refused / Error / Outcome unknown). | Settings → Integrations → "MCP API keys" and "Connected apps", expandable on each key or app with Read and write access | The receipt (Klorn's own record of what Klorn did today), or agent mode. It never lists reads, and never shows message content. |
| **Find a time** | The panel that takes people, a length and a date range and answers the first slots free for everyone whose calendar is visible, each read in every listed time zone. People whose calendars are not visible are named as unknown, never counted as free. Results can become a draft event or be copied as times. | Calendar header (secondary action), `f` in Calendar, the command palette; behind `SCHEDULING_PANEL` (default OFF) | A booking link (not offered), or anything that writes to a calendar: it only proposes. |
| **Schedule** | The panel in the mail reader for MEETING mail: the times the mail proposes, each quoted from the mail and checked against the user's calendar (Free / Conflicts with …) and, when visible, the sender's. "Use this time" opens the event composer; nothing is saved or sent until the user saves. Internal name: Scheduling panel. | Mail reader, MEETING mail; behind `SCHEDULING_PANEL` (default OFF) | The MEETING lane itself (a lane is a classification, never an action), or an automatic acceptance. |
| **Up next** | The next one or two timed events with a countdown and, only when the event has a link on a known meeting service, **Join**. | Windows tray menu and tooltip, Mac Dock menu, Calendar rail; behind `CALENDAR_V2` (default OFF) | A notification feed or a to-do list. All-day events are never "up next". |
| **Needs you** | The ranked list at the top of Today of everything that waits on the user's own decision or action: PUSH mail, MEETING requests, reply deadlines, Approvals and accounts that need reconnecting. Its length is **the one number** (`needsYouCount`): the only number badge in the app (Today, the bell's For you, the Dock / taskbar, the tab title, the phone icon). Served by `GET /api/today/needs-you` behind `SHELL_V3` (default OFF). | Today, the bell's "For you" tab, every badge | A lane (there are still exactly five; Needs you is a view that mixes lane and non-lane items and gets no lane chip or colour), or a count of QUEUE mail. Reading a row does not clear it: handling it does. |
| **People home** | Internal name of the people-first Home (founder design v10, 2026-12-24): a strip of the people who wait for the user and the people the user waits for, and one sheet with the open mail and the answers to pick. On screen it is still **Home**; Mail is labelled **All mail** (모든 메일). It arranges Needs you, Due soon and Waiting on and never recounts them. Nothing is sent without the Send click. | `/today`, and the frame around Mail and Calendar, behind `PEOPLE_HOME` (default OFF, on top of `SHELL_V3`) | A contact list, a lane, or user-facing copy. A mail with a caution (first mail from an address plus a changed bank account or a lookalike domain) gets no ready-made answer. Answers are prepared (one model call) only for a mail the user opens or asks about, never for the one Home opens by itself. |
| **Brief** | The short paragraph at the top of Today that sums up the day; the whole text is **Full brief** (`/today/brief`). Formerly the **Briefing** nav item. Behind `SHELL_V3`. | Today header; Full brief page | A notification digest or a mail summary of one thread. |
| **Assistant panel** | The conversation panel that opens on the right of any screen (Ctrl/⌘+J, the toolbar button; a full page on phones). "Assistant" stays the name of the AI itself. Replaces the Assistant nav section behind `SHELL_V3`. | Every desktop screen; phone tab "Assistant" | A nav section, Approvals, or agent mode. |
| **Plan & usage** | One Settings screen for the plan, billing and AI usage. Extends "Plan and billing"; replaces the separate Billing and Usage pages behind `SHELL_V3`. | Settings → Plan & usage (`/settings/plan`) | **Subscriptions** (mailing lists in Mail). |
| **Chats** | The user's past conversations with the Assistant: pin, search, rename, delete, the same list on every platform. | The Assistant panel's conversation list | **Activity** / its History view (what Klorn did), or Approvals. |
| **Profile photo** | A person's own photo, uploaded by them in Settings and shown beside their proven mail to the people they chose: **Nobody**, **Only people at {company}** or **People at other companies too** (companies on the team plan). Exists only inside a company on the team plan. The organization's owner sets the widest choice (`photoSharing`). Behind `PROFILE_PHOTOS_ENABLED` (default OFF). In Korean 프로필 사진. | Settings → Profile & sign-in; Settings → Team (the owner's limit); a sender's face on Home, in an open mail and in the mail table | A company logo, a photo taken from Google, contacts or Gravatar, or a sign that a sender without one is not on Klorn. Never shown on a sender that is not proven or beside a caution. |
| **Coupons to use** | The coupons, credits and gift cards a mail gave to this user (an apology, a birthday, a return), kept so they are not forgotten once the mail is settled: what it is worth, who gave it, the code to copy and the last day, with one reminder before it. **Done** takes one away for good; deleting its mail does too, archiving does not. A code that opens a door or an account is none. In Korean 쓸 수 있는 쿠폰, in Chinese 可用的优惠券. | The quiet end of Home's sheet, only when there is one; behind `COUPON_KEEP_ENABLED` (default OFF) | A shop's offer to everybody (never kept), a lane, a to-do, or part of **the one number**. |
| **Bills higher than usual** | Recurring bills clearly higher than the user's own last ones, also when already paid automatically: this amount and the one before, for two weeks or until **Done**. It asks for a look; it never says why unless the mail does. In Korean 평소보다 많이 나온 청구서, in Chinese 比平时高的账单. | The quiet end of Home's sheet, and a line above the open mail; behind `BILL_COMPARE_ENABLED` (default OFF) | A warning of fraud, a payment, a lane, or part of **the one number**. |
| **Checklist** | What the person has to do, is doing and has done: **To do** / **Doing** / **Done** (해야 할 일 / 하는 중 / 끝낸 일; 待办 / 进行中 / 完成), seen as **Today**, **Work** or **All**. Each item is **Work** or **Personal**. A confirmed promise is one item, not two. **Found in your mail** are suggestions: they are not on the checklist until the person adds them. Klorn never ticks an item; it asks "Is this done?". In Korean 체크리스트, in Chinese 清单. | Home (a few lines at the top) and its own page `/today/checklist`; "Add to checklist" on a mail | **Needs you** (what waits in mail and approvals, and the one number badge: checklist items are not in it), a lane, or a list shared with colleagues. |
| **Account name** | The user's own short name for one connected mail account ("Work", "Naver"), at most 24 characters. Asked once at first run, edited in Settings → Accounts. With none set the account goes by its Gmail local part, or by its provider's name. | First run ("Name your accounts", `SHELL_V3`), Settings → Accounts → "Account names", and wherever the account is shown | An account switcher, or a colour tag. Labels only (README §2.1). |

## The four states: the shown words

Behind `FOUR_STATES_ENABLED` (default OFF, on top of `PEOPLE_HOME`) nobody is shown a lane. Every mail
belongs to a matter, and a matter stands in one of four states. They are not
the lanes under other names: a state says whose turn it is, and it changes when
mail goes out as well as when it comes in.

| State (API) | English | Korean | Chinese | It means |
| --- | --- | --- | --- | --- |
| `mine` | For you | 내 일 | 需要我处理 | The user answers or acts. A promise they made keeps it here, with its day. When in doubt, it is here. |
| `waiting` | Waiting | 기다림 | 等待中 | The user did their part. It comes back to `mine` when no answer came in time. |
| `see` | To read | 보기만 | 仅供查看 | Nothing to do. Also mail with a warning about its sender. |
| `done` | Done | 끝 | 已完成 | Finished, on evidence, never by silence, and always to be taken back. |

- **One number**: matters in `mine`. Home, Mail and every badge show the same.
- "Later" and "Not sorted yet" are small groups beside the four and in none of their numbers.
- Whether the phone rings is a separate decision and is never read off the state.
- The lanes below stay in the database, the API, code, the search syntax and the rule language, for alerts
  and the calendar. Words typed for them in a search or a rule keep working.
- Words the states replaced are not shown to anyone who has the states: Push,
  Meeting, Queue, Info, Silent, and 지금 확인, 약속, 시간 날 때, 참고, 조용히 as names of a place.
- A **lesson** is what one move teaches about later mail. Settings → Rules lists
  them as "What Klorn learned" (Klorn이 배운 것, Klorn 学到的). Forgetting one is a no for good.

## The lanes

Exactly five, fixed. Never invent a sixth, and never rename one. The
canonical list lives in `packages/api/prisma/schema.prisma` on
`AttentionItem.tier`:

| Lane | Means |
|---|---|
| **PUSH** | Interrupt the user now. |
| **MEETING** | Scheduling mail. Notifies like PUSH, plus a calendar cross-check: proposed slot, conflicts, slots verified free for both sides. |
| **QUEUE** | Worth reading today; no banner. This is the default. |
| **INFO** | Calm transactional record — receipts, confirmations, status notices. Filed; no reply ever expected. |
| **SILENT** | Recorded, never rendered. The row exists for ground-truth feedback. |

### Legacy values

`AUTO` and `CALL` are **v1 tiers, retired**. Rows written before v2 still
carry them and are folded into the live lanes by `normalizeTier` on read.
Never emit them from new code, and never show them in UI copy.

`AUTO` in particular was the value users misread most — it meant "Klorn was
confident enough not to ask," a *classification*, never "Klorn replied for
me." Any copy implying a lane acts on its own is wrong, which is why the
desktop ships a lane guide.

## Two different "language" settings

They are not the same knob, and conflating them produces a Korean reply
announced by an English banner:

- **App language** — the UI chrome of one client. Local to that client (the Mac
  reads macOS's language; the web has its own setting).
- **Notification language** — the language Klorn writes *its own* notifications
  in ("Draft ready"). Server-side (`AutomationConfig.notificationLanguage`),
  because a push is composed on the server where there is no client locale.
- **Reply language** — not a setting at all. A reply always follows the
  language of the mail it answers.

## Two different "auto"

Also distinct, also easy to conflate:

- **AUTO (retired lane)** — a v1 classification label. Took no action, and
  no longer exists in new writes. See "Legacy values" above.
- **Agent mode = AUTO** — how much the agent may do without asking
  (`SHADOW` / `SUGGEST` / `AUTO`). Even here, sending mail is excluded from
  pre-approval on purpose: a bad auto-reply costs more trust than the saved
  click is worth.

## Rule

If a new surface needs a name, take it from this table or add a row here first.
The cost of two words for one thing is a user who can't tell what they're
looking at.
