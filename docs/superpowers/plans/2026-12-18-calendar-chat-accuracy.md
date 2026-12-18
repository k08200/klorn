# Calendar & Chat accuracy — master plan (2026-12-18)

Source of truth for the parallel sessions below. Every session reads this file
first, stays inside its **owned files**, and stops to report instead of editing
a file another session owns. Root-cause line numbers are as of `c6e3991`.

## 0. What the user hit (founder report, 2026-12-14 → 12-18)

In Assistant › Chat a user outside Korea asked for a date-only reminder event
(a payment due on 2027-06-01, "with a reminder"). Result:

- The draft card showed `5월 31일 (월) · 08:00–08:00`, then `6월 1일 (화) · 00:00–00:00`.
- The assistant said it cannot make all-day events, set reminders, delete or edit.
- The calendar ended up with **3** copies of that event; old cards still show "Save to calendar".
- Calendar page shows "Gathering calendar context…" and blanks on every month change.
- Only a month view; the user wants Day / Week / Month / **Year** / Schedule.
- Time zone must follow where the user is (a US-Pacific user; the app assumed KST).
- Chat page: the page keeps scrolling past the end, the thread is squeezed, and
  there is no way to pick an earlier chat session (only "New chat").

## 1. Root causes (verified in code)

| # | Symptom | Root cause |
|---|---|---|
| R1 | Jun 1 became May 31 08:00 (LA) | Chat prompt hard-codes `+09:00` (`api/src/agentcore/chat-engine.ts:162`); `get_current_time` is hard-coded to Asia/Seoul (`api/src/agentcore/tool-executor.ts:644-661`); tool examples use `+09:00` (`api/src/pim/calendar.ts:559-563,598-602`). The chat engine never calls `getUserTimeZone`. |
| R2 | `08:00–08:00`, `00:00–00:00` | `formatRange` in `web/src/components/event-draft-card.tsx:26-43` formats in the **browser** zone (not `useDisplayTimeZone()`), prints only the start date, has no all-day / multi-day branch. |
| R3 | No all-day | `create_event` tool schema has no `all_day` (`pim/calendar.ts:551-582`); `validateEventDraft` (`chat-engine.ts:202-227`) keeps only title/start/end/location/attendees; the card POST sends no `allDay`. |
| R4 | No reminder | No reminder field in the tool, the draft, the card POST, or `POST /api/calendar` (`routes/calendar.ts:345-414` never reads `reminderMinutes`). Provider already supports it (`pim/calendar-providers/google.ts:335-342`). |
| R5 | Description dropped | `validateEventDraft` drops `description`. |
| R6 | 3 duplicate events, cards keep saying "Save" | Card saved-state is React state only (`event-draft-card.tsx:77,101-113`); nothing writes "saved" back to `Message.metadata.eventDraft` (`routes/chat-conversations.ts:866-882`); `POST /api/calendar` has no idempotency. Event rows have no origin, so the assistant cannot say where an event came from. |
| R7 | Cannot delete / edit from chat | `delete_event` is not in `CHAT_TOOL_NAMES` (`chat-engine.ts:55-66`); there is no update tool. REST `PATCH/DELETE /api/calendar/:id` exist. |
| R8 | Calendar blanks on every navigation | Query key changes per range; while `isLoading` the whole grid is unmounted (`web/src/app/calendar/page.tsx:431-435,504`; `components/calendar/calendar-v2.tsx:522`). No `placeholderData` anywhere. |
| R9 | Past months / >30 days ahead missing | Sync fetches only `now → now+30d`, max 100 (`api/src/pim/calendar-sync.ts:30-52`). |
| R10 | All-day events land a day early in LA | Sync stores all-day as `new Date("YYYY-MM-DD")` = UTC midnight (`api/src/google-calendar-time.ts:113-124`), but the web places every event by its instant in the display zone (`web/src/app/calendar/page.tsx` ~225, `components/calendar/time-grid/layout.ts:170-186`). Write side slices `startTime.slice(0,10)` (`google.ts:69-73`), wrong for a UTC ISO string. Klorn-created all-day rows store the raw client instant (`routes/calendar.ts` `insertUserCalendarRow`). |
| R11 | Multi-day events missing at range start | `GET /api/calendar` filters on `startTime` only (`routes/calendar.ts:218-247`). |
| R12 | No week/day/year views | Legacy page = month only. Day/3-day/Week/Month/Agenda exist in `CalendarV2` behind `CALENDAR_V2` (off). No Year view anywhere. (The 2026-12 redesign spec cut Year on Mac; the founder now asks for it — this plan follows the founder.) |
| R13 | Zone not "where I am" | Zone = `AutomationConfig.timezone` (default `Asia/Seoul`), synced from the device zone only in AUTO mode (`web/src/lib/time-zone-sync.ts`). A MANUAL zone never follows travel and nothing tells the user. No geolocation (blocked by Permissions-Policy on purpose). |
| R14 | Chat sessions not selectable | Hub chat (`web/src/app/chat/chat-view.tsx`, used by `/assistant/chat`) always opens the newest conversation and offers only "New chat". The list exists (`GET /api/chat/conversations`, `web/src/components/assistant/history.tsx`) but is mounted only in the `CHAT_PANEL_V2` panel. |
| R15 | Chat page scrolls past the end / thread squeezed | Hub section height is `md:h-dvh` (`chat-view.tsx:112`) inside a frame that adds the hub tab row and padding, so the page is taller than the viewport. The squeezed thread in the founder's Windows screenshot is **not yet reproduced** — reproduce first (Playwright at 2000×990 and 1280×800), then fix. |

## 2. Decisions all sessions share

- **D1 — All-day storage convention.** An all-day event is stored as UTC midnight
  of its calendar date: `startTime = YYYY-MM-DDT00:00:00.000Z`, `endTime` = UTC
  midnight of the **exclusive** end date (Google's convention). This is what sync
  already stores. Every writer normalizes to it; every reader places an all-day
  event by its **UTC date** (`iso.slice(0,10)`), never by the display zone.
- **D2 — All-day on the wire.** Clients send all-day as date-only strings
  (`"2027-06-01"`, end `"2027-06-02"`) with `allDay: true`. The server also
  accepts a full ISO for all-day and uses the **local date in the user's zone**
  (not a UTC slice).
- **D3 — The user's zone on the server** is `getUserTimeZone(userId)`
  (`api/src/user-timezone.ts`). Nothing on the chat path may assume KST.
- **D4 — Display zone on the web** is `useDisplayTimeZone()`. No
  `Intl.DateTimeFormat(undefined, …)` without `timeZone` for event times.
- **D5 — Flags.** Bug fixes ship unflagged. New features ship behind an
  OFF-by-default flag (CLAUDE.md doctrine). Year view lives inside the existing
  `CALENDAR_V2` surface. Flag flips are a separate founder decision.
- **D6 — Real-world writes stay confirm-first.** Chat never writes the calendar
  itself: create / update / delete are cards the user confirms.
- **D7 — Location = the device's zone.** "Location-based" means the OS zone
  (Windows/macOS "set time zone automatically" is location-based). No browser
  geolocation, no IP lookup.

## 3. Sessions, branches and file ownership

Five sessions run **in parallel**, each on its own branch cut from
`claude/sleepy-shannon-kf5la7` (which carries this file). Session 6 starts only
after Session 1 is merged. A file not listed under a session is **read-only**
for that session; if a session finds it must change one, it stops and reports.

### Locale files (shared, conflict-safe rule)

`packages/web/src/lib/locales/{en,ko}.ts` (and `zh.ts` if a key needs it) are
edited by several sessions. Each session inserts its new keys **only directly
below its own anchor key**, as one contiguous block, in every locale file:

| Session | Anchor key (insert the new block on the line after it) | Key prefix |
|---|---|---|
| S1 | `"calendar.gathering"` | `chat.eventDraft.*` |
| S3 | `"calendar.v2.view.agenda"` | `calendar.v2.*` |
| S4 | `"settings.tz.search"` | `settings.tz.*` |
| S5 | `"chat.newChat"` | `chat.sessions.*` |

S2 adds no strings. Never reorder or reformat existing lines.

### Tests

New tests go in **new** files named after the session (e.g.
`packages/api/src/__tests__/chat-event-draft-tz.test.ts`). Edit an existing test
file only when it tests a file the session owns, and say so in the report.

---

### S1 — Chat event drafts (branch `claude/cal-s1-chat-drafts`) — R1–R6, R11, D1 writes

Owned files:
- `packages/api/src/agentcore/chat-engine.ts`
- `packages/api/src/agentcore/tool-executor.ts` (**only** the `get_current_time` case and its tool description)
- `packages/api/src/pim/calendar.ts` (**only** `CALENDAR_TOOLS` schemas/descriptions)
- `packages/api/src/routes/calendar.ts` (whole file)
- `packages/api/src/routes/chat-conversations.ts`
- `packages/web/src/components/event-draft-card.tsx`
- locale block under `"calendar.gathering"`

Work:
1. **User zone in chat.** Resolve `getUserTimeZone(userId)` once per turn; inject a
   system line "Current time: <ISO with the user's offset> (<IANA zone>), weekday".
   Replace the `+09:00` rule in the prompt with "use the user's zone and offset
   from Current time unless the user names another zone". Make `get_current_time`
   return the user's zone (`time_zone`, `local` ISO with offset, `formatted`,
   `day_of_week`, `utc`); drop the KST-only fields. Remove `+09:00` from the tool
   examples. Check the autonomous agent still gets a correct offset (it already
   reads the user zone; do not edit `autonomous-agent.ts`).
2. **Tool schema.** `create_event` gains `all_day` (boolean), `reminder_minutes`
   (integer 0–40320, popup), `description` (string). Prompt: "a date with no
   time (pay day, birthday, '6월 1일에 넣어줘') is all-day; for all-day pass
   start_time/end_time as YYYY-MM-DD with an exclusive end date".
3. **Draft.** `EventDraft` gains `allDay?`, `reminderMinutes?`, `description?`,
   `timeZone` (the user zone used), and a server-made `draftId` (stable, unique;
   assigned where the message metadata is written in `chat-conversations.ts`).
   Validation per D2.
4. **Card.** `formatRange` → display zone (D4); all-day → "6월 1일 (화) · 종일";
   multi-day → show both dates; timed same-day → `HH:mm–HH:mm`. Show the reminder
   ("알림: 하루 전 09:00" / "30분 전") and the zone when it differs from the display
   zone. POST sends `allDay`, `reminderMinutes`, `description`, `draftId`. Do not
   send v2 fields (they reroute to `createEventV2`).
5. **Saved state + no duplicates.** `POST /api/calendar` accepts `draftId`: if an
   event was already created for that draft, return it (200, `duplicate: true`)
   instead of creating another; on success write `savedEventId` + `savedAt` into
   the owning message's `metadata.eventDraft` (verify the message belongs to the
   user). The card renders "Saved" from `draft.savedEventId` after a reload.
6. **POST reads `reminderMinutes`** (validate range) and passes it to
   `createUserCalendarEvent` (already supported downstream).
7. **D1 in `insertUserCalendarRow`**: all-day rows stored as UTC-midnight dates
   (covers the legacy and the v2 write path).
8. **R11**: `GET /api/calendar` returns events that **overlap** the range
   (`startTime < end AND endTime > start`).
9. Tests: zone injection (LA user → `-07:00/-08:00`), get_current_time zone,
   draft validation (all-day, reminder, description), draftId idempotency,
   saved-state write, overlap query, all-day row normalization.

### S2 — Calendar data accuracy (branch `claude/cal-s2-data`) — R9, R10 (provider side)

Owned files:
- `packages/api/src/pim/calendar-providers/google.ts`
- `packages/api/src/google-calendar-time.ts`
- `packages/api/src/pim/calendar-sync.ts`
- `packages/api/src/pim/calendar-window-reconcile.ts` (only if the window change needs it)

Work:
1. `googleEventTimes` all-day: date-only input → as is; full ISO → the local date
   in `input.timeZone` (D2), never a UTC slice.
2. `mapGoogleEventTimes` all-day: explicit `Date.UTC(y,m,d)` per D1 (behaviour
   pinned by a test; no change of stored value for date-only strings).
3. Sync window: past 60 days → next 400 days, paginate Google `nextPageToken`
   up to a hard cap (e.g. 2,500 events per account per sync). Make sure
   `removeRowsMissingFromWindow` uses the same window so nothing outside it is
   deleted.
4. Tests for all three.

### S3 — Calendar screen (branch `claude/cal-s3-views`) — R8, R10 (web side), R12

Owned files:
- `packages/web/src/app/calendar/**`
- `packages/web/src/components/calendar/**` (new `year-view.tsx` here)
- locale block under `"calendar.v2.view.agenda"`

Work:
1. **No blanking (R8):** `placeholderData: keepPreviousData` for the range queries
   (legacy page + `useCalendarEvents`). Show "Gathering…" only on the very first
   load; later loads keep the grid and show a small non-blocking progress line.
2. **All-day placement (D1):** every reader (legacy month, compact month, phone
   agenda, v2 time grid all-day row, month/agenda list, peek labels) keys all-day
   events by UTC date. Multi-day all-day events appear on every day they cover.
3. **Year view (R12):** add `"year"` to `CalendarViewKind`, segment and key `y`
   (matches Google's `y`/`6`), 12 mini months with busy-day dots, click a day →
   Day view, ‹ › moves a year, fetch range = the whole year.
4. **Views:** segment order Day · Week · Month · Year · Schedule (rename the
   Agenda label to "Schedule"/"일정"); 3-day stays for narrow widths.
5. Tests in new `web-calendar-*.test.ts` files (view-model year math, all-day keys).
6. Note: the user sees these views only once `CALENDAR_V2` is on for them
   (founder can add their id to `ROLLOUT_COHORT_USER_IDS` with `CALENDAR_V2=cohort`).

### S4 — Time zone follows the device (branch `claude/cal-s4-timezone`) — R13, D7

Owned files:
- `packages/web/src/lib/time-zone.ts`, `lib/time-zone-sync.ts`, `lib/use-time-zone.ts`
- `packages/web/src/app/settings/_sections/time-zone-picker.tsx`, `use-profile.ts`
- new `packages/web/src/components/time-zone-prompt.tsx`, mounted from `packages/web/src/components/app-shell.tsx`
- `packages/api/src/config.ts` and the `/me` flag field in `packages/api/src/routes/auth.ts` (new flag `TIME_ZONE_TRAVEL_PROMPT`, default off)
- locale block under `"settings.tz.search"`

Work:
1. Behind `TIME_ZONE_TRAVEL_PROMPT`: when the account is MANUAL and the device
   zone differs, a dismissible prompt "Your device is on Los Angeles time (PT).
   Use it?" → [Use device time zone] (switches to Automatic) / [Keep Seoul].
   Dismissal remembered per device zone.
2. Settings copy: Automatic explains it follows the device's location-based zone.
3. Tests for the decision function (pure).

### S5 — Chat page sessions & layout (branch `claude/chat-s5-sessions`) — R14, R15

Owned files:
- `packages/web/src/app/chat/chat-view.tsx`, `packages/web/src/app/chat/page.tsx`
- `packages/web/src/app/assistant/chat/page.tsx`
- `packages/web/src/lib/use-assistant-chat.ts` (and its session store module if separate)
- `packages/web/src/components/assistant/history.tsx` (only if reuse needs a prop)
- locale block under `"chat.newChat"`

Work:
1. **R15 first:** reproduce with Playwright (2000×990, 1280×800, 390×844) on the
   hub chat; find the exact cause of the extra page scroll and the squeezed
   thread; fix so the page never scrolls and the thread fills the height.
2. **R14:** a Chats list beside the thread (≥840px) / a "Chats" sheet (phone),
   reusing `ChatHistory`: select a session, New chat, rename/pin/delete as the
   component already supports. Selecting sets the session selection
   (`updateChatSession({ selection: { kind: "id", id } })`).
3. Screenshots before/after in the report. Tests for any pure logic.

### S6 — Chat edit & delete cards (branch `claude/cal-s6-chat-edit`, stacked on `claude/cal-s1-chat-drafts`) — R7

S1 is open as k08200/klorn#2000. S6 branches from S1's head and its PR goes up
after #2000 merges (then: merge `main` into S6, retarget to `main`).

Owned: the S1 files again, plus `packages/web/src/components/event-change-card.tsx`
(new) and its test.

1. `list_events` output gains, per event: `id`, `all_day`, and the user's zone
   (one `time_zone` field on the result), times formatted in that zone.
2. `update_event` and `delete_event` are chat tools that **draft** a change; they
   never write (D6). The event is resolved by `id` from `list_events`; a title-only
   reference that matches more than one event is answered with a question, not a guess.
3. The draft is stored on the assistant message like the create draft (`draftId`),
   with a before/after view for update and the event summary for delete.
4. The card: Update shows changed fields only (old → new) and "Apply"; Delete shows
   the event and "Delete" (danger style, the `Button` primitive). Each acts at most
   once (same single-flight + stored result as S1's save), reads "Updated ✓" /
   "Deleted ✓" after reload, and a stale draft (event gone or changed since) says so.
5. Writes go through the existing `PATCH` / `DELETE /api/calendar/:id` routes
   (provider-backed events included); no new write path.
6. Dedupe S1's leftover: the all-day date math is duplicated in `chat-engine.ts`
   and `routes/calendar.ts` — move it to one helper both import.
7. Schema changes are proposals only (report, no migration): a DB unique key on
   `draftId` for cross-instance save-once, and `CalendarEvent.createdVia`.

New UI strings in all 3 locales (anchor block `calendar.chatEdit.*`). Web code
uses v3 tokens only — `node .github/scripts/check-design-tokens.mjs` must pass
(retired `ink-mid` / `ink-dim` / `line` / raw `<button>` fail CI Lint).

### Follow-ups on the open PRs (coordinating session, not a new session)

- F1 (S3, #2002): Year view — the last month rows sit below an inner scroll with a
  weak cue; make the year grid fit or show a clear scroll affordance.
- F2 (S3, #2002): calendar page `<main>` overflows 8px at 1440×900 (908 vs 900).
- F3 (S4, #2003): `.env.example` documents `TIME_ZONE_TRAVEL_PROMPT=false`.
- F4 (S4, #2003): screenshot the Settings time-zone section.

### Follow-ups after the merges (other clients and loose ends)

The web was the only client the sessions above changed. The other clients
read the same wire, so D1/D2 and the S6 cards reach them too:

- F5 (`apps/mobile`, branch `claude/mobile-chat-card-compat`): the mobile
  agenda places all-day events by the zone instant, so a D1 event (UTC
  midnight) shows on two days east of UTC and on the day before west of it.
  Port the web's `allDayRange` (D1 reading, legacy local-midnight rows by the
  zone) to agenda, detail, search and the draft card; New event sends dates
  (D2). The chat thread offers only create drafts (an S6 `kind` card is no
  card), shows a stored card as Saved, and shows the reminder line.
- F6 (api + web, after #2006 merges): S6 change cards go to every chat
  client in `eventDraft`. Shipped Mac builds decode `eventDraft` strictly
  (the legacy reply throws on a missing `title`), so a change card can fail
  the whole reply there. Send a change card only to a client that declares
  `cards: ["eventChange"]` (the web does); other clients get the reply text
  and a line saying the change is confirmed in the web app.
- F7 (web, after #2003 merges): `timeZoneTravelPrompt` on the web `User`
  type in `lib/auth.tsx`; drop the cast in `components/time-zone-prompt.tsx`.
- Founder decision, not done: rename / pin / delete in the chat list stay hidden
  while `CHAT_PANEL_V2` is off; flag flips (`CALENDAR_V2`, `TIME_ZONE_TRAVEL_PROMPT`).

## 4. Every session's definition of done

1. Read this file and CLAUDE.md first.
2. Gate (CLAUDE.md): `pnpm install --frozen-lockfile`; `(cd packages/api && npx prisma generate)`;
   `biome check --diagnostic-level=error packages/`; `pnpm --filter @klorn/api typecheck`;
   `pnpm --filter @klorn/web typecheck`; `(cd packages/api && npx vitest run)`; `pnpm -r build`.
3. UI sessions: screenshot the changed screens (Playwright) and attach paths in the report.
4. Also run every CI guard: each `node .github/scripts/check-*.mjs` the workflows call
   (design tokens, i18n parity, lanes, …) — `check-release-version` is tag-only.
5. Commit (conventional commits, English) and push **only** to the session's own
   branch. Do not open a PR; the coordinating session decides.
6. Report: what changed per root cause, files touched (must be ⊆ owned files),
   gate output, anything left undone or out of scope.

## 5. Completion (2026-12-18)

Every item above was re-checked against `main` after the session PRs merged;
each gap the audit found was fixed in its own PR. Evidence: the PR, the test
that pins it (`packages/api/src/__tests__/…` unless a path is given), and a
screenshot where the item is visual. Screenshots were taken with Playwright
against `pnpm build && pnpm start`, every API call mocked with neutral data,
in `screenshots-2026-12-18/` next to this file.

### Root causes

| Item | Fixed in | Pinned by |
|---|---|---|
| R1 zone on the chat path | #2000 | `chat-event-draft-tz.test.ts`, `chat-event-draft-current-time.test.ts`; no `+09:00`/KST in the tool schema: `chat-event-draft-tools.test.ts` (#2021) |
| R2 card time range | #2000; year on a next-year card #2034 | `web-chat-event-draft-card.test.ts` (zone line, all-day / multi-day range, year, save body); `chat-event-cards-1440x900.png` |
| R3 all-day | #2000 | `chat-event-draft-save.test.ts`, `chat-event-draft-tools.test.ts` |
| R4 reminder | #2000; Mac #2011; mobile #2025 | `chat-event-draft-save.test.ts`; Mac `SelfCheck.swift`; `apps/mobile/src/api/wire.test.ts` |
| R5 description | #2000; tests #2021 | `chat-event-draft-tools.test.ts` (trim / cap / blank) |
| R6 save once | #2000, #2015 (`CalendarEvent.chatDraftId` + partial unique index); mobile #2025; Mac #2030 (+ #2032) | `chat-event-draft-id.test.ts`, `calendar-chat-draft-id-pg.test.ts` (two concurrent saves → one row), `web-chat-event-draft-card.test.ts` (`isSavedCard`) |
| R7 edit / delete from chat | #2006 | `chat-event-change.test.ts`, `chat-event-change-routes.test.ts`, `web-chat-event-change-card.test.ts` |
| R8 no blanking on navigation | #2002; tests #2034 | `web-calendar-no-blanking.test.ts`, `web-calendar-v2-wiring.test.ts` |
| R9 sync window | #2001 | `calendar-s2-sync-window.test.ts` |
| R10 all-day by UTC date | #2001 (read/sync), #2002 (web), #2018 (Today), #2021 (PATCH) | `calendar-s2-all-day-times.test.ts`, `web-calendar-all-day-keys.test.ts`, `web-today-all-day.test.ts`, `calendar-patch-all-day.test.ts` |
| R11 multi-day at range start | #2000; exclusive end #2021 | `calendar-unified-read.test.ts`, `chat-event-draft-save.test.ts` |
| R12 Day / Week / Month / Year / Schedule | #2002 (inside `CALENDAR_V2`) | `web-calendar-year-view.test.ts`, `web-calendar-no-blanking.test.ts` (Year → Day, view keys, labels en/ko/zh); `calendar-{day,week,month,year,schedule}-1440x900.png` |
| R13 zone follows the device | #2003 (`TIME_ZONE_TRAVEL_PROMPT`), #2008 | `web-time-zone.test.ts`, `web-time-zone-travel-prompt.test.ts`, `packages/web/e2e/calendar-timezone.spec.ts` |
| R14 pick an earlier chat | #2004 | `web-chat-sessions.test.ts`, `packages/web/e2e/chat-sessions-layout.spec.ts` |
| R15 chat page fills, never scrolls | #2004; re-measure #2033 | `packages/web/e2e/chat-sessions-layout.spec.ts` (2000×990, 1280×800, 800×700, 390×844, Windows title bar, time-zone card shown then dismissed at 1440×900 and 1280×800); `chat-2000x990.png`, `chat-1280x800.png` |

### Decisions

| Item | Evidence |
|---|---|
| D1 UTC-midnight all-day, exclusive end | every writer: create #2000, sync #2001, PATCH #2021; every reader: web #2002, Today #2018, mobile #2007 — tests as R10 |
| D2 date-only on the wire | `chat-event-draft-save.test.ts`, `calendar-patch-all-day.test.ts` (a full ISO is the local date in the user's zone) |
| D3 `getUserTimeZone` on the chat path | `chat-event-draft-tz.test.ts` |
| D4 `useDisplayTimeZone()` for event times | #2002, #2018 (Today summary, inbox previews) — `web-pending-action-preview.test.ts` |
| D5 flags | no flag flipped; Year inside `CALENDAR_V2`, travel prompt behind `TIME_ZONE_TRAVEL_PROMPT` |
| D6 confirm-first | create / edit / delete are cards (#2000, #2006) |
| D7 zone = OS zone | #2003; no geolocation or IP lookup |

### Follow-ups

| Item | Evidence |
|---|---|
| F1 Year view scroll cue | #2002 — bottom fade while months sit below the fold; `calendar-year-1440x900.png`, `calendar-year-1280x800.png` |
| F2 calendar `<main>` overflow | #2002 — `main.scrollHeight − clientHeight = 0` and document overflow 0 in Day, Week, Month, Year and Schedule at 1440×900 and 1280×800 (Playwright, this audit); `calendar-month-1440x900.png` |
| F3 `.env.example` | #2003 |
| F4 Settings time-zone section | `settings-time-zone-1440x900.png` (device zone America/Los_Angeles, Automatic) |
| F5 mobile | #2007; save body #2025 |
| F6 change cards only to clients that declare them | #2006 — `routes-chat-conversations.test.ts`, `web-chat-cards.test.ts` |
| F7 `timeZoneTravelPrompt` typed on `User` | #2008 |
| F8 Mac cards (all-day, reminder, draft id) | #2011; V2 card label and Saved state #2030 (+ #2032) (`SelfCheck.swift`) |

### Known limits (not fixed here; each needs a founder decision or is out of scope)

- Mac Assistant panel V2 "Review in Calendar" opens the Calendar V2 editor, which
  has no reminder field, and the V2 write path (`createEventV2`) ignores
  `draftId` and reminders. Making it save-once is feature work behind
  `CALENDAR_V2` + `CHAT_PANEL_V2`.
- The legacy Mac chat history drops event cards; a Mac multi-day all-day label
  shows no dates.
- Edit / delete cards are not at-most-once across API instances: a second tap
  shows "gone" / "stale" instead of acting twice.
- R14's side-by-side breakpoint is a 42rem container query, not 840px.
- Rename / pin / delete in the chat list stay hidden while `CHAT_PANEL_V2` is off
  (flag flip = founder decision), as do `CALENDAR_V2` and `TIME_ZONE_TRAVEL_PROMPT`.
- KST remains the fallback zone for an account with no zone and no device signal.
