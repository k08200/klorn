# Calendar & chat accuracy — deploy notes (2026-12)

What the calendar/chat accuracy work changes in production, what to watch
after deploy, and what it leaves for later. Plan and root causes (R1–R15,
decisions D1–D7): `docs/superpowers/plans/2026-12-18-calendar-chat-accuracy.md`.

## What ships

| PR | Area | Change |
| --- | --- | --- |
| #2000 | chat (S1) | Event drafts are resolved in the user's zone, carry all-day and reminders, and save at most once (`draftId`) |
| #2001 | sync (S2) | Sync window is 60 days back → 400 days ahead, up to 2,500 events per account per sync; all-day dates are read correctly |
| #2002 | calendar (S3) | Views keep their state on navigation, all-day events are placed by date (D1), and there is a Year view |
| #2003 | time zone (S4) | Offer the device time zone to pinned (MANUAL) accounts, behind `TIME_ZONE_TRAVEL_PROMPT` |
| #2004 | chat (S5) | The hub chat fits `<main>`; earlier chats can be picked; New chat |
| #2006 | chat (S6) | Edit / delete calendar cards from chat, confirmed before they apply; only clients that declare `cards: ["eventChange"]` receive them |
| #2007 | mobile (F5) | Mobile reads all-day events by date and skips edit / delete cards |
| #2008 | web (F7) | `timeZoneTravelPrompt` on the web `User` type (no behaviour change) |

## Deploy notes

- **First sync after deploy is larger.** Before this change a sync listed only
  the next 30 days, at most 100 events. Now `calendar-sync.ts` lists from 60
  days back to 400 days ahead (`CALENDAR_SYNC_PAST_DAYS`,
  `CALENDAR_SYNC_WINDOW_DAYS`), up to `CALENDAR_SYNC_MAX_RESULTS` = 2,500 events
  per account per sync.
  - Google pages through the listing 250 at a time, up to that cap.
  - Outlook and CalDAV (iCloud, Naver) read up to the same cap.
  - The first sync per account backfills the past 60 days and the next 400
    days, so watch the sync duration and provider quota for the first hours.
- **A capped listing removes nothing.** When a listing reaches the cap it is
  incomplete. CalDAV and Outlook then delete no rows just because they are
  absent from it.
- **All-day storage (D1).** All-day events are stored at UTC midnight of their
  date, ending at UTC midnight of the day after (exclusive). Rows written
  before this change at a local-midnight instant are still read by the
  display zone, so existing rows need no migration.
- **No schema migration.** Nothing in this set changes `schema.prisma`.

## Flags (all ship OFF; flipping is a separate decision)

| Flag | Where | Effect when on |
| --- | --- | --- |
| `TIME_ZONE_TRAVEL_PROMPT` | api (`/me` → `timeZoneTravelPrompt`) | Offers "Use device time zone" to a pinned account whose device reports another zone |
| `CALENDAR_V2` | api | Unchanged by this work |
| `CHAT_PANEL_V2` | web | Unchanged: rename / pin / delete in the chat list stay hidden while it is off |

## Client compatibility

- **Web** renders create, edit and delete cards. It sends
  `cards: ["mailAction", "eventChange"]` (`lib/chat-cards.ts`).
- **Mac app (shipped builds)** decodes `eventDraft` as a create draft. It
  never receives an edit / delete card:
  - the reply has no `eventDraft`, and a line says to confirm on the web;
  - the stream does not announce the card.
- **Mobile app** builds before #2007 render whatever arrives in
  `metadata.eventDraft` from history. A change card made on the web can show
  there as an empty create card until the app updates.
- **Telegram** stores every calendar card with a `draftId`, so the card can be
  applied once from the web. Its notice tells a change card apart from a new
  draft.

## Known limitations (not fixed here)

- **Double save across instances.** A chat draft is saved at most once per API
  instance (`saveDraftOnce` keeps the in-flight save in memory, then marks the
  stored card `savedEventId`). If two taps land on two instances within the
  same moment, both can write an event. A unique key on the draft id needs a
  schema change, which the founder has not decided yet.
- **Created-via marker.** Events made from chat are not marked as such
  (`CalendarEvent.createdVia` was proposed). Duplicates written before #2000
  stay until the user deletes them.

## After deploy, check

1. A linked Google account syncs past months and next year. In the logs, sync
   duration stays bounded and no listing hits the cap unexpectedly.
2. An all-day event shows on one day only, in a zone east and a zone west of
   UTC (for example `Asia/Seoul` and `America/Los_Angeles`).
3. Chat: "add Rent on the 1st, all day" → card → Save twice → exactly one
   event.
4. Chat on the web: "move Team sync to 10" → change card → Apply → "Updated".
5. A client sending `cards: ["mailAction"]` gets the same turn with
   `eventDraft: null` and the "open Klorn on the web" line.
