/**
 * Calendar API — Manage events and schedule
 *
 * Provides local calendar events stored in DB + optional Google Calendar sync.
 */
import type { CalendarListResponse } from "@klorn/contract";
import type { CalendarEvent, Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess, requireEntitled } from "../billing/entitlement-guard.js";
import { CALENDAR_V2_FLAGS, calendarV2Live, calendarV2OpenTo } from "../config.js";
import { prisma } from "../db.js";
import { hasExplicitOffset, naiveLocalToUtc } from "../google-calendar-time.js";
import {
  deleteAttentionForCalendarEvents,
  upsertAttentionForCalendarEvent,
} from "../judge/attention-mirror.js";
import { COST_CAP_HTTP_STATUS, costCapRefusal } from "../llm/cost-cap-refusal.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import {
  isGoogleAuthError,
  isGoogleNotFoundError,
  markGoogleTokenForReconnect,
} from "../mail/gmail.js";
import {
  createEvent as googleCreateEvent,
  deleteEvent as googleDeleteEvent,
  updateEvent as googleUpdateEvent,
} from "../pim/calendar.js";
import { BUSY_DAYS_MAX, daysBetween, isDateKey, readBusyDays } from "../pim/calendar-busy-days.js";
import { dedupeCalendarEvents } from "../pim/calendar-dedupe.js";
import { readNextEvents } from "../pim/calendar-next.js";
import { connectPrimaryCalendar } from "../pim/calendar-providers/dispatch.js";
import { eventSourceForGoogleId, PRIMARY_CALENDAR_REF_ID } from "../pim/calendar-rows.js";
import {
  calendarSourceScope,
  isCalendarRowVisible,
  withReadOnlyFlag,
} from "../pim/calendar-scope.js";
import { withSourceLabels } from "../pim/calendar-source-label.js";
import { readSyncTimezone, syncPrimaryCalendarWindow } from "../pim/calendar-sync.js";
import { listCalendarAccounts, primaryRef } from "../pim/calendar-targets.js";
import { safeMeetingLink } from "../pim/meeting-link.js";
import { buildMeetingPrepPack } from "../pim/meeting-prep-pack.js";
import {
  eventWriteFailure,
  type ProviderFailureCode,
  providerFailureMessage,
  publicFailure,
} from "../public-failure.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import {
  addDaysToDateKey,
  DEFAULT_TIME_ZONE,
  localDateKey,
  parseTimeZoneInput,
} from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";
import {
  createEventV2,
  deleteFromLocatedCalendar,
  hasV2Fields,
  parseV2Fields,
  patchEventV2,
} from "./calendar-v2-writes.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const listEventsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    days: { type: "string", maxLength: 500 },
    start: { type: "string", maxLength: 500 },
    end: { type: "string", maxLength: 500 },
  },
} as const;

const TITLE_MAX = 300;

/**
 * Events synced from a linked calendar are read-only mirrors (C2): Klorn holds
 * only calendar.readonly there, and the next sync would silently revert an edit
 * or bring a deleted event back.
 */
const LINKED_READ_ONLY = "This event comes from a linked calendar and is read-only in Klorn.";

function isLinkedCalendarRow(event: { sourceAccountId?: string | null }): boolean {
  return (event.sourceAccountId ?? null) !== null;
}

/**
 * The one validation the write routes share: a title that is a non-empty
 * string, ISO times that parse, and an end after the start. Returns the
 * message for a 400, or null when the input is sound. Fields that are
 * absent (a partial PATCH) are not judged — the caller merges first.
 */
export function eventWriteError(input: {
  title?: unknown;
  startTime?: unknown;
  endTime?: unknown;
}): string | null {
  if (input.title !== undefined) {
    if (typeof input.title !== "string" || !input.title.trim()) return "title is required";
    if (input.title.length > TITLE_MAX) return `title must be at most ${TITLE_MAX} characters`;
  }
  const start = input.startTime === undefined ? null : parseIso(input.startTime);
  const end = input.endTime === undefined ? null : parseIso(input.endTime);
  if (input.startTime !== undefined && !start) return "startTime must be an ISO date-time";
  if (input.endTime !== undefined && !end) return "endTime must be an ISO date-time";
  if (start && end && end.getTime() <= start.getTime()) return "endTime must be after startTime";
  return null;
}

function parseIso(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export interface UserCalendarEventInput {
  title: string;
  description?: string;
  startTime: string;
  endTime: string;
  location?: string;
  meetingLink?: string;
  color?: string;
  allDay: boolean;
  /** Already validated invitees; the provider emails them when non-empty. */
  attendees: string[];
  /** One popup reminder this many minutes before; only a synced Google event carries it. */
  reminderMinutes?: number;
  /** The chat card this event is saved from; unique per user (saveDraftOnce). */
  chatDraftId?: string;
}

/**
 * Another instance already saved this chat card: the (userId, chatDraftId)
 * unique index refused the second row. The provider copy this call wrote has
 * been removed again (best effort); saveDraftOnce returns the first row.
 */
export class ChatDraftAlreadySaved extends Error {
  constructor() {
    super("chat draft already saved");
  }
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

/**
 * Write one event the user approved: to Google Calendar when connected, then
 * the local row (GOOGLE with the id Google returned, LOCAL without), then its
 * attention mirror. The single create path for POST /api/calendar and the
 * smart action's "Add to calendar" (routes/smart-actions.ts) — both run only
 * after the user tapped Save on a confirm card.
 */
export async function createUserCalendarEvent(
  userId: string,
  input: UserCalendarEventInput,
): Promise<{ event: CalendarEvent; googleId: string | null }> {
  const { title, description, startTime, endTime, location } = input;
  // Try to sync to Google Calendar
  let googleId: string | null = null;
  try {
    const result = await googleCreateEvent(
      userId,
      title,
      startTime,
      endTime,
      description,
      location,
      input.attendees,
      input.allDay,
      input.reminderMinutes !== undefined ? { reminderMinutes: input.reminderMinutes } : {},
    );
    if ("eventId" in result && result.eventId) {
      googleId = result.eventId;
    }
  } catch (err) {
    // Facts only (the HTTP status among them): the API's message can name an
    // attendee, and the error carries the event it sent.
    logDbFailure("[CALENDAR] Google sync on create failed", err, {
      level: "error",
      ids: { userId },
    });
  }

  let event: CalendarEvent;
  try {
    event = await insertUserCalendarRow(userId, input, googleId);
  } catch (err) {
    if (!input.chatDraftId || !isUniqueViolation(err)) throw err;
    // Lost the race for this card to another instance: take back the provider
    // copy so the user's calendar holds one event, not two.
    if (googleId) {
      try {
        await googleDeleteEvent(userId, googleId);
      } catch (deleteErr) {
        logDbFailure("[CALENDAR] duplicate draft provider copy not removed", deleteErr, {
          level: "error",
          ids: { userId },
        });
        captureDbFailure("[CALENDAR] duplicate draft provider copy not removed", deleteErr, {
          tags: { scope: "calendar.draft.duplicate-provider-copy", userId },
        });
      }
    }
    throw new ChatDraftAlreadySaved();
  }
  return { event, googleId };
}

/**
 * The local row of an event the user saved, and its attention mirror. The one
 * CalendarEvent insert for user writes: createUserCalendarEvent above and the
 * CALENDAR_V2 write (routes/calendar-v2-writes.ts), which passes the instants
 * the provider stored (`instants`) so a naive start read in a named zone is
 * stored where the provider put it.
 */
export async function insertUserCalendarRow(
  userId: string,
  input: Pick<
    UserCalendarEventInput,
    | "title"
    | "description"
    | "startTime"
    | "endTime"
    | "location"
    | "meetingLink"
    | "color"
    | "allDay"
    | "chatDraftId"
  >,
  googleId: string | null,
  instants?: { start: Date; end: Date },
  calendarId?: string,
): Promise<CalendarEvent> {
  // D1: an all-day row is stored as UTC midnight of its date, with the
  // exclusive end date — what sync stores, so every reader keys it by UTC date.
  const allDay = input.allDay ? await allDayInstants(userId, input.startTime, input.endTime) : null;
  const event = await prisma.calendarEvent.create({
    data: {
      userId,
      // C1 dual-write: a Google id makes the row GOOGLE, none makes it LOCAL.
      // Never taken from the request body.
      ...eventSourceForGoogleId(googleId),
      title: input.title,
      description: input.description || null,
      startTime: allDay?.start ?? instants?.start ?? new Date(input.startTime),
      endTime: allDay?.end ?? instants?.end ?? new Date(input.endTime),
      location: input.location || null,
      // Shown as a link and handed to the model: https only, else none.
      meetingLink: safeMeetingLink(input.meetingLink),
      color: input.color || null,
      allDay: input.allDay,
      googleId,
      // Which calendar holds it: the one the write named, else the account's
      // own (the older create writes the primary calendar). A LOCAL row has none.
      calendarId: googleId ? (calendarId ?? PRIMARY_CALENDAR_REF_ID) : null,
      ...(input.chatDraftId ? { chatDraftId: input.chatDraftId } : {}),
    },
  });
  await upsertAttentionForCalendarEvent(event);
  return event;
}

/*
 * The all-day date math and the reminder check below are the ONE copy: the
 * chat engine's draft validation (agentcore/chat-engine.ts) imports them, so a
 * chat draft and the route that saves it can never read a date differently.
 */
export const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Google's popup reminder ceiling: four weeks. */
export const MAX_REMINDER_MINUTES = 40_320;

/** A reminder the provider accepts (whole minutes, 0–40320), else undefined. */
export function parseReminderMinutes(value: unknown): number | undefined {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n)) return undefined;
  return n >= 0 && n <= MAX_REMINDER_MINUTES ? n : undefined;
}

/** An all-day value as a date key (D2): a date as is, a time as its local date in `timeZone`. */
function dateKeyOf(value: string, timeZone: string): { key: string; midnight: boolean } | null {
  const trimmed = value.trim();
  if (DATE_ONLY.test(trimmed)) {
    return Number.isNaN(Date.parse(`${trimmed}T00:00:00Z`))
      ? null
      : { key: trimmed, midnight: true };
  }
  const instant = hasExplicitOffset(trimmed)
    ? new Date(trimmed)
    : naiveLocalToUtc(trimmed, timeZone);
  if (!instant || Number.isNaN(instant.getTime())) return null;
  const key = localDateKey(instant, timeZone);
  // Local midnight of that date: the instant equals the start of its own day.
  const dayStart = naiveLocalToUtc(`${key}T00:00:00`, timeZone);
  return { key, midnight: dayStart !== null && dayStart.getTime() === instant.getTime() };
}

/**
 * All-day start/end as date keys with an EXCLUSIVE end (D1/D2). An end instant
 * past local midnight counts its own day; an end on or before the start (a
 * "same day" or inclusive end), or none, becomes the day after the start.
 */
export function allDayRangeIn(
  start: string,
  end: string | undefined,
  timeZone: string,
): { startDate: string; endDate: string } | null {
  const first = dateKeyOf(start, timeZone);
  if (!first) return null;
  const last = end ? dateKeyOf(end, timeZone) : null;
  let endDate = last ? (last.midnight ? last.key : addDaysToDateKey(last.key, 1)) : null;
  if (!endDate || endDate <= first.key) endDate = addDaysToDateKey(first.key, 1);
  return { startDate: first.key, endDate };
}

/** The user's zone for reading an all-day value; a failed lookup uses the product default. */
async function zoneFor(userId: string): Promise<string> {
  try {
    return await getUserTimeZone(userId);
  } catch (err) {
    logDbFailure("[CALENDAR] user time zone lookup failed", err, { ids: { userId } });
    return DEFAULT_TIME_ZONE;
  }
}

/**
 * All-day start/end as date keys with an exclusive end (D2): date-only input
 * as is, a full ISO read as its local date in the user's zone. The zone is
 * looked up only when a value carries a time.
 */
export async function allDayDates(
  userId: string,
  startTime: string,
  endTime: string,
): Promise<{ startDate: string; endDate: string } | null> {
  const needsZone = !DATE_ONLY.test(startTime.trim()) || !DATE_ONLY.test(endTime.trim());
  const zone = needsZone ? await zoneFor(userId) : DEFAULT_TIME_ZONE;
  return allDayRangeIn(startTime, endTime, zone);
}

/** D1: UTC midnight of the start date and of the exclusive end date. */
export async function allDayInstants(
  userId: string,
  startTime: string,
  endTime: string,
): Promise<{ start: Date; end: Date } | null> {
  const dates = await allDayDates(userId, startTime, endTime);
  if (!dates) return null;
  return {
    start: new Date(`${dates.startDate}T00:00:00.000Z`),
    end: new Date(`${dates.endDate}T00:00:00.000Z`),
  };
}

/** A chat draft's id (routes/chat-conversations.ts mints a UUID). */
const DRAFT_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Saves of one chat draft in flight on this instance: a double tap (or two
 * open copies of the card) waits for the first save instead of writing a
 * second event. Across instances the stored `savedEventId` and the
 * (userId, chatDraftId) unique row are the guard.
 */
const draftSavesInFlight = new Map<string, Promise<DraftSave>>();

export interface DraftSave {
  event: CalendarEvent;
  duplicate: boolean;
}

interface DraftMessage {
  id: string;
  metadata: Prisma.JsonValue;
}

/** The user's own assistant message carrying this draft, or null. */
async function findDraftMessage(userId: string, draftId: string): Promise<DraftMessage | null> {
  return prisma.message.findFirst({
    where: {
      role: "ASSISTANT",
      conversation: { userId },
      metadata: { path: ["eventDraft", "draftId"], equals: draftId },
    },
    select: { id: true, metadata: true },
  });
}

/** The visible row saved from this chat card, if any (cross-instance save-once). */
async function findDraftEvent(userId: string, draftId: string): Promise<CalendarEvent | null> {
  return prisma.calendarEvent.findFirst({
    where: { userId, chatDraftId: draftId, ...calendarSourceScope() },
  });
}

function storedDraft(metadata: Prisma.JsonValue): Record<string, unknown> | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const draft = (metadata as Record<string, unknown>).eventDraft;
  return draft && typeof draft === "object" && !Array.isArray(draft)
    ? (draft as Record<string, unknown>)
    : null;
}

/**
 * Save a chat draft at most once: an event already written for it is returned
 * (`duplicate`), a new one is written and marked on the stored card
 * (`savedEventId`, `savedAt`) so the card reads "Saved" after a reload.
 */
export async function saveDraftOnce(
  userId: string,
  draftId: string,
  create: () => Promise<CalendarEvent>,
): Promise<DraftSave> {
  const key = `${userId}:${draftId}`;
  const running = draftSavesInFlight.get(key);
  if (running) {
    const first = await running;
    return { event: first.event, duplicate: true };
  }
  const save = (async (): Promise<DraftSave> => {
    const message = await findDraftMessage(userId, draftId);
    const draft = message ? storedDraft(message.metadata) : null;
    // An edit or delete card is applied through PATCH / DELETE, never saved as a new event.
    if (draft && draft.kind !== undefined) throw new DraftKindMismatch();
    const savedId = typeof draft?.savedEventId === "string" ? draft.savedEventId : null;
    if (savedId) {
      const existing = await prisma.calendarEvent.findUnique({ where: { id: savedId } });
      if (existing && existing.userId === userId && isCalendarRowVisible(existing)) {
        return { event: existing, duplicate: true };
      }
      // Deleted since: the user saving again means a new event.
    }
    // The card's own saved state can lag (its write failed, or another
    // instance is still writing it): the row keyed by the card is the record.
    const keyed = await findDraftEvent(userId, draftId);
    if (keyed) return { event: keyed, duplicate: true };
    let event: CalendarEvent;
    try {
      event = await create();
    } catch (err) {
      if (!(err instanceof ChatDraftAlreadySaved)) throw err;
      const first = await findDraftEvent(userId, draftId);
      if (!first) throw err;
      return { event: first, duplicate: true };
    }
    if (message && draft) {
      try {
        const metadata = message.metadata as Record<string, unknown>;
        await prisma.message.update({
          where: { id: message.id },
          data: {
            metadata: {
              ...metadata,
              eventDraft: { ...draft, savedEventId: event.id, savedAt: new Date().toISOString() },
            } as Prisma.InputJsonValue,
          },
        });
      } catch (err) {
        // The event stands; only the card's stored state is behind.
        logDbFailure("[CALENDAR] draft saved-state write failed", err, {
          level: "error",
          ids: { userId, messageId: message.id },
        });
        captureDbFailure("[CALENDAR] draft saved-state write failed", err, {
          tags: { scope: "calendar.draft.saved-state", userId },
        });
      }
    }
    return { event, duplicate: false };
  })();
  draftSavesInFlight.set(key, save);
  try {
    return await save;
  } finally {
    draftSavesInFlight.delete(key);
  }
}

/** POST /api/calendar named the id of an edit or delete card. */
export class DraftKindMismatch extends Error {
  constructor() {
    super("draftId names an edit or delete card");
  }
}

/** A draftId from a request, or null when it is not one routes/chat-conversations.ts could mint. */
function parseDraftId(value: unknown): string | null {
  return typeof value === "string" && DRAFT_ID.test(value) ? value : null;
}

// ── Chat edit / delete cards (S6, R7) ───────────────────────────────────────
//
// The chat engine never writes the calendar (D6): update_event / delete_event
// store a change card on the assistant message (`metadata.eventDraft` with
// `kind: "update" | "delete"`), and the user's tap applies it through the
// PATCH / DELETE routes below with the card's `draftId`. Then the route
// applies what the card SHOWED — the stored change, never fields from the
// request — at most once, and only to the event as the card saw it.

/** What a change card showed of an event; compared before the change is applied. */
export interface EventSnapshot {
  title: string;
  /** Timed: the ISO instant. All-day: its UTC date, YYYY-MM-DD (D1). */
  startTime: string;
  /** Timed: the ISO instant. All-day: the EXCLUSIVE end date. */
  endTime: string;
  allDay: boolean;
  location: string | null;
  description: string | null;
}

type SnapshotRow = Pick<
  CalendarEvent,
  "title" | "startTime" | "endTime" | "allDay" | "location" | "description"
>;

export function eventSnapshot(row: SnapshotRow): EventSnapshot {
  const at = (date: Date) => (row.allDay ? date.toISOString().slice(0, 10) : date.toISOString());
  return {
    title: row.title,
    startTime: at(row.startTime),
    endTime: at(row.endTime),
    allDay: row.allDay,
    location: row.location ?? null,
    description: row.description ?? null,
  };
}

function sameInstant(a: unknown, b: string): boolean {
  if (typeof a !== "string") return false;
  const left = Date.parse(a);
  return !Number.isNaN(left) && left === Date.parse(b);
}

/** True when the event still reads as the stored snapshot: the card is not stale. */
export function snapshotMatches(stored: unknown, row: SnapshotRow): boolean {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return false;
  const before = stored as Record<string, unknown>;
  const now = eventSnapshot(row);
  return (
    before.title === now.title &&
    before.allDay === now.allDay &&
    sameInstant(before.startTime, now.startTime) &&
    sameInstant(before.endTime, now.endTime) &&
    (before.location ?? null) === now.location &&
    (before.description ?? null) === now.description
  );
}

/** The fields a stored update card changes, as the PATCH body; null when it changes nothing. */
export function changeDraftBody(changes: unknown): Record<string, unknown> | null {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) return null;
  const c = changes as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  if (typeof c.title === "string") body.title = c.title;
  if (typeof c.startTime === "string") body.startTime = c.startTime;
  if (typeof c.endTime === "string") body.endTime = c.endTime;
  if (typeof c.allDay === "boolean") body.allDay = c.allDay;
  for (const field of ["location", "description"] as const) {
    if (typeof c[field] === "string" || c[field] === null) body[field] = c[field];
  }
  return Object.keys(body).length > 0 ? body : null;
}

interface ChangeDraft {
  message: DraftMessage;
  draft: Record<string, unknown>;
}

/** The user's own change card with this id, for this kind and this event; else null. */
async function findChangeDraft(
  userId: string,
  draftId: string,
  kind: "update" | "delete",
  eventId: string,
): Promise<ChangeDraft | null> {
  const message = await findDraftMessage(userId, draftId);
  const draft = message ? storedDraft(message.metadata) : null;
  if (!message || !draft || draft.kind !== kind || draft.eventId !== eventId) return null;
  return { message, draft };
}

/** Mark the stored card applied, so it reads "Updated" / "Deleted" after a reload. */
async function markChangeApplied(userId: string, found: ChangeDraft): Promise<void> {
  try {
    await prisma.message.update({
      where: { id: found.message.id },
      data: {
        metadata: {
          ...(found.message.metadata as Record<string, unknown>),
          eventDraft: { ...found.draft, appliedAt: new Date().toISOString() },
        } as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    // The change stands; only the card's stored state is behind.
    logDbFailure("[CALENDAR] change card applied-state write failed", err, {
      level: "error",
      ids: { userId, messageId: found.message.id },
    });
    captureDbFailure("[CALENDAR] change card applied-state write failed", err, {
      tags: { scope: "calendar.draft.applied-state", userId },
    });
  }
}

/**
 * Change cards being applied on this instance: a second tap (or a second open
 * copy of the card) waits for the first, then finds the card applied. Across
 * instances the stored `appliedAt` is the guard (a DB key is proposed).
 */
const draftChangesInFlight = new Map<string, Promise<unknown>>();

async function oneChangeAtATime<T>(key: string, run: () => Promise<T>): Promise<T> {
  for (let running = draftChangesInFlight.get(key); running; ) {
    await running.catch(() => undefined);
    running = draftChangesInFlight.get(key);
  }
  const current = run();
  draftChangesInFlight.set(key, current);
  try {
    return await current;
  } finally {
    if (draftChangesInFlight.get(key) === current) draftChangesInFlight.delete(key);
  }
}

const EVENT_GONE = { error: "Event not found", code: "EVENT_GONE" } as const;
const DRAFT_STALE = {
  error: "This event changed after the card was made.",
  code: "DRAFT_STALE",
} as const;
export const DRAFT_MISMATCH = { error: "draftId does not match this event" } as const;

/**
 * Apply a stored change card through `write` (the route's own write): at
 * most once, only to the event as the card saw it, then mark it applied.
 */
async function applyChangeDraft(
  reply: FastifyReply,
  userId: string,
  eventId: string,
  draftId: string,
  kind: "update" | "delete",
  write: (found: ChangeDraft) => Promise<unknown>,
): Promise<unknown> {
  return oneChangeAtATime(`${userId}:${draftId}`, async () => {
    const found = await findChangeDraft(userId, draftId, kind, eventId);
    if (!found) return reply.code(400).send(DRAFT_MISMATCH);
    const existing = await prisma.calendarEvent.findUnique({ where: { id: eventId } });
    if (typeof found.draft.appliedAt === "string") {
      // Applied before: answer it again, write nothing.
      if (kind === "delete") return { deleted: true, duplicate: true };
      return existing ? { ...existing, duplicate: true } : reply.code(404).send(EVENT_GONE);
    }
    if (!existing || !isCalendarRowVisible(existing) || existing.userId !== userId) {
      return reply.code(404).send(EVENT_GONE);
    }
    if (!snapshotMatches(found.draft.before, existing)) return reply.code(409).send(DRAFT_STALE);
    const result = await write(found);
    if (reply.statusCode < 300) await markChangeApplied(userId, found);
    return result;
  });
}

/** PATCH /api/calendar/:id, with or without a card: the one update write. */
/** Exactly UTC midnight: an all-day bound in the stored convention (D1). */
const UTC_MIDNIGHT = /^(\d{4}-\d{2}-\d{2})T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)$/;

/**
 * One all-day bound of a PATCH as allDayInstants reads it: the request's value,
 * else the stored one. UTC midnight is a D1 date (a stored bound read back and
 * sent again, as the Google write reads it — pim/calendar-providers/google.ts
 * allDayDateOf), any other value is read in the user's zone (D2).
 */
function allDayPatchValue(requested: unknown, stored: Date, storedAllDay: boolean): string {
  if (typeof requested === "string") {
    const midnight = UTC_MIDNIGHT.exec(requested.trim());
    return midnight ? midnight[1] : requested;
  }
  // A stored all-day bound is a D1 date; a stored timed bound is an instant.
  const iso = stored.toISOString();
  return storedAllDay ? iso.slice(0, 10) : iso;
}

async function patchEvent(
  reply: FastifyReply,
  uid: string,
  id: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const existing = await prisma.calendarEvent.findUnique({ where: { id } });
  if (!existing || !isCalendarRowVisible(existing) || existing.userId !== uid) {
    return reply.code(404).send({ error: "Event not found" });
  }
  if (isLinkedCalendarRow(existing)) return reply.code(409).send({ error: LINKED_READ_ONLY });

  // The model's title field is `title`; `summary` stays accepted as an
  // alias (the old name silently never updated anything — audit 2026-07-20).
  const title = body.title !== undefined ? body.title : body.summary;
  const invalid = eventWriteError({
    title,
    startTime: body.startTime,
    endTime: body.endTime,
  });
  if (invalid) return reply.code(400).send({ error: invalid });
  // A moved start with the old end (or vice versa) must still be ordered.
  let mergedStart =
    typeof body.startTime === "string" ? new Date(body.startTime) : existing.startTime;
  let mergedEnd = typeof body.endTime === "string" ? new Date(body.endTime) : existing.endTime;
  if (mergedEnd.getTime() <= mergedStart.getTime()) {
    return reply.code(400).send({ error: "endTime must be after startTime" });
  }
  // D1: an edit that leaves the event all-day stores UTC midnight of its dates
  // (exclusive end), as create does — whether it moved the times or turned a
  // timed event all-day.
  const mergedAllDay = typeof body.allDay === "boolean" ? body.allDay : existing.allDay;
  const timesChanged = typeof body.startTime === "string" || typeof body.endTime === "string";
  if (mergedAllDay && (timesChanged || !existing.allDay)) {
    const d1 = await allDayInstants(
      uid,
      allDayPatchValue(body.startTime, existing.startTime, existing.allDay),
      allDayPatchValue(body.endTime, existing.endTime, existing.allDay),
    );
    if (d1) {
      mergedStart = d1.start;
      mergedEnd = d1.end;
    }
  }

  // Only allow safe fields — prevent userId/id overwrite
  const data: Record<string, unknown> = {};
  if (typeof title === "string") data.title = title;
  if (body.description !== undefined) data.description = body.description;
  if (body.location !== undefined) data.location = body.location;
  if (body.allDay !== undefined) data.allDay = body.allDay;
  if (typeof body.startTime === "string" || mergedStart !== existing.startTime) {
    data.startTime = mergedStart;
  }
  if (typeof body.endTime === "string" || mergedEnd !== existing.endTime) data.endTime = mergedEnd;

  // CALENDAR_V2: a Google event may live in a calendar other than the
  // primary one, and the edit may move it or change its guests.
  if (
    calendarV2OpenTo(uid) &&
    (hasV2Fields(body) || body.attendees !== undefined || existing.googleId)
  ) {
    const fields = parseV2Fields(body);
    if (typeof fields === "string") return reply.code(400).send({ error: fields });
    return patchEventV2(
      reply,
      uid,
      {
        existing,
        data,
        title: typeof title === "string" ? title : undefined,
        description:
          body.description !== undefined ? (body.description as string | null) : undefined,
        location: body.location !== undefined ? (body.location as string | null) : undefined,
        mergedStart,
        mergedEnd,
        timesChanged: timesChanged || data.startTime !== undefined,
        allDay: mergedAllDay,
      },
      fields,
    );
  }

  // Push the edit to Google FIRST when the event is synced. When Google does
  // not take it, Klorn's copy stays as it was and the caller hears about it: the
  // next sync would undo a local-only edit that had been answered as saved.
  if (existing.googleId) {
    const elsewhere = secondaryCalendarOf(existing);
    try {
      const result = await googleUpdateEvent(uid, existing.googleId, {
        ...(typeof title === "string" ? { summary: title } : {}),
        ...(body.description !== undefined
          ? { description: body.description as string | null }
          : {}),
        ...(body.location !== undefined ? { location: body.location as string | null } : {}),
        // A switch between all-day and timed sends the times too.
        ...(data.startTime !== undefined ||
        data.endTime !== undefined ||
        mergedAllDay !== existing.allDay
          ? {
              startTime: mergedStart.toISOString(),
              endTime: mergedEnd.toISOString(),
              allDay: mergedAllDay,
            }
          : {}),
        ...(elsewhere ? { calendarId: elsewhere } : {}),
      });
      if ("error" in result) {
        // result.error may quote the API's message; pim/calendar.ts already
        // logged the failure's facts.
        console.warn("[calendar] Google update failed, nothing changed");
        return refuseGoogleWrite(reply, result.code ?? "INTERNAL_ERROR");
      }
    } catch (err) {
      logDbFailure("[calendar] Google update threw, nothing changed", err, {
        ids: { userId: uid },
      });
      captureDbFailure("[calendar] Google update threw, nothing changed", err, {
        tags: { scope: "calendar.update.google-sync" },
        extra: { userId: uid, googleId: existing.googleId },
      });
      return refuseGoogleWrite(reply, eventWriteFailure(err).code);
    }
  }

  const event = await prisma.calendarEvent.update({
    where: { id },
    data,
  });
  await upsertAttentionForCalendarEvent(event);
  return event;
}

/** The stored calendar of an event written to one other than the primary. */
function secondaryCalendarOf(row: { calendarId?: string | null }): string | undefined {
  return row.calendarId && row.calendarId !== PRIMARY_CALENDAR_REF_ID ? row.calendarId : undefined;
}

/** Google did not take a write, so nothing changed: 404 when the event is gone there. */
function refuseGoogleWrite(reply: FastifyReply, code: ProviderFailureCode) {
  return reply
    .code(code === "PROVIDER_NOT_FOUND" ? 404 : 502)
    .send({ error: providerFailureMessage(code, "googleCalendar"), code });
}

/**
 * Delete the event at Google; why it is still there, or null once it is not. One
 * already gone (404/410) counts as deleted, and so does one of a Google account
 * the user has disconnected. CALENDAR_V2: from whichever writable
 * calendar holds it (an event can be written to a secondary one).
 */
async function deleteAtGoogle(
  userId: string,
  googleId: string,
  row: { calendarId?: string | null },
): Promise<ProviderFailureCode | null> {
  try {
    if (
      calendarV2OpenTo(userId) &&
      (await deleteFromLocatedCalendar(userId, googleId, row.calendarId))
    ) {
      return null;
    }
    const elsewhere = secondaryCalendarOf(row);
    const result = elsewhere
      ? await googleDeleteEvent(userId, googleId, elsewhere)
      : await googleDeleteEvent(userId, googleId);
    if (!("error" in result)) return null;
    // Google disconnected altogether, not merely expired: nothing else could
    // ever remove Klorn's copy, so the delete goes through here alone.
    const linked = await prisma.userToken.findFirst({
      where: { userId, provider: "google" },
      select: { id: true },
    });
    return linked ? result.code : null;
  } catch (err) {
    if (isGoogleNotFoundError(err)) return null;
    logDbFailure("[calendar] Google delete failed, nothing changed", err, { ids: { userId } });
    captureDbFailure("[calendar] Google delete failed, nothing changed", err, {
      tags: { scope: "calendar.delete.google-sync" },
      extra: { userId, googleId },
    });
    return eventWriteFailure(err).code;
  }
}

/** DELETE /api/calendar/:id, with or without a card: the one delete write. */
async function deleteEventRoute(reply: FastifyReply, userId: string, id: string): Promise<unknown> {
  const event = await prisma.calendarEvent.findUnique({ where: { id } });
  if (!event || !isCalendarRowVisible(event) || event.userId !== userId) {
    return reply.code(404).send({ error: "Event not found" });
  }
  if (isLinkedCalendarRow(event)) return reply.code(409).send({ error: LINKED_READ_ONLY });

  // Google first, when the event is synced: if it does not let go of the event,
  // Klorn keeps it too and says so, or the next sync would bring it back.
  if (event.googleId) {
    const refused = await deleteAtGoogle(userId, event.googleId, event);
    if (refused) return refuseGoogleWrite(reply, refused);
  }

  await prisma.calendarEvent.delete({ where: { id } });
  await deleteAttentionForCalendarEvents([id], userId);
  return reply.code(204).send();
}

/**
 * Naming guests makes Google write to them, so it needs a plan that includes it;
 * the user's own event does not. An edit that names nobody mails nobody, also on
 * an event that already has guests.
 */
async function requireEntitledForGuests(request: FastifyRequest, reply: FastifyReply) {
  const body = (request.body ?? {}) as { attendees?: unknown; sendInvites?: unknown };
  const guests = Array.isArray(body.attendees)
    ? body.attendees.length > 0
    : Boolean(body.attendees);
  if (guests || body.sendInvites === true) return requireEntitled(request, reply);
}

export async function calendarRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  // Usable free tier: reading the calendar + conflict/prep views is core free
  // value, so admit any non-hard-walled user. Adding, changing and
  // deleting an own event by hand is free too; with guests it sends mail to
  // others, and that stays Pro (requireEntitledForGuests). No-op pre-launch.
  app.addHook("preHandler", requireAppAccess);

  // List events — supports ?start=ISO&end=ISO or ?days=N (from today)
  app.get("/", { schema: { querystring: listEventsQuerySchema } }, async (request) => {
    const uid = getUserId(request);
    const { days, start, end } = request.query as { days?: string; start?: string; end?: string };

    let rangeStart: Date;
    let rangeEnd: Date;

    if (start && end) {
      rangeStart = new Date(start);
      rangeEnd = new Date(end);
    } else {
      const daysAhead = Number(days) || 14;
      rangeStart = new Date();
      rangeStart.setHours(0, 0, 0, 0);
      rangeEnd = new Date(rangeStart.getTime() + daysAhead * 24 * 60 * 60 * 1000);
    }

    const rows = await prisma.calendarEvent.findMany({
      where: {
        userId: uid,
        // R11: every event that OVERLAPS the range — one starting in it, or a
        // multi-day one that started before it and is still running. The end
        // is exclusive: an event starting exactly at it belongs to the next range.
        OR: [
          { startTime: { gte: rangeStart, lt: rangeEnd } },
          { startTime: { lt: rangeStart }, endTime: { gt: rangeStart } },
        ],
        ...calendarSourceScope(),
      },
      orderBy: { startTime: "asc" },
    });

    // An invite in both the primary and a linked calendar is two rows (C2).
    const events = dedupeCalendarEvents(rows).map(withReadOnlyFlag);
    return { events: await withSourceLabels(uid, events) };
  });

  // Dates and counts only, for a year view (pim/calendar-busy-days.ts). An older
  // server answers this path as an unknown event id, 404: clients fall back to the list.
  app.get(
    "/busy-days",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["from", "to", "timeZone"],
          properties: {
            from: { type: "string", maxLength: 10 },
            to: { type: "string", maxLength: 10 },
            timeZone: { type: "string", maxLength: 64 },
          },
        },
      },
    },
    async (request, reply) => {
      const { from, to, timeZone } = request.query as Record<"from" | "to" | "timeZone", string>;
      const zone = parseTimeZoneInput(timeZone);
      const days = isDateKey(from) && isDateKey(to) ? daysBetween(from, to) : 0;
      if (!zone || days < 1 || days > BUSY_DAYS_MAX) {
        return reply.code(400).send({ error: "Invalid range or time zone" });
      }
      return readBusyDays(getUserId(request), from, to, zone);
    },
  );

  // CALENDAR_V2 (OFF by default): dark while off, even unauthenticated; in
  // cohort mode the same 404 for a user outside it.
  const calendarV2Gate = {
    onRequest: darkRouteGate(calendarV2Live),
    preHandler: cohortGate(CALENDAR_V2_FLAGS),
  };

  // The accounts' calendars Klorn can write to, with their colours (the
  // composer's calendar picker). ?include=readonly lists the linked accounts'
  // own calendars too (one provider call each), all `writable: false`.
  app.get(
    "/calendars",
    {
      ...calendarV2Gate,
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { include: { type: "string", enum: ["readonly"] } },
        },
      },
    },
    async (request) => {
      const uid = getUserId(request);
      const { include } = request.query as { include?: string };
      const accounts = await listCalendarAccounts(uid, { includeReadOnly: include === "readonly" });
      return { accounts, defaultRef: primaryRef() } satisfies CalendarListResponse;
    },
  );

  // Up next: the next two timed events, for the tray, the menu bar and the
  // Dock. One indexed read, no provider call; join links on known meeting
  // hosts only (pim/calendar-next.ts).
  app.get(
    "/next",
    { ...calendarV2Gate, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (request) => readNextEvents(getUserId(request)),
  );

  // Get deterministic prep pack for a meeting/event
  app.get("/:id/prep-pack", async (request, reply) => {
    const uid = getUserId(request);
    const { id } = request.params as { id: string };
    const pack = await buildMeetingPrepPack(uid, id);
    if (!pack) return reply.code(404).send({ error: "Event not found" });
    return pack;
  });

  // Get single event
  app.get("/:id", async (request, reply) => {
    const uid = getUserId(request);
    const { id } = request.params as { id: string };
    const event = await prisma.calendarEvent.findUnique({ where: { id } });
    // Another user's id gets the same 404 as a missing one: no answer says it exists.
    if (!event || !isCalendarRowVisible(event) || event.userId !== uid) {
      return reply.code(404).send({ error: "Event not found" });
    }
    const [labelled] = await withSourceLabels(uid, [withReadOnlyFlag(event)]);
    return labelled;
  });

  // Parse free text (voice transcript) into an event draft — read-side, free
  // tier included. The client prefills the New event modal; the SAVE still
  // goes through the Pro-gated POST "/" below.
  app.post(
    "/parse-event",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      const body = (request.body ?? {}) as { text?: unknown };
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return reply.code(400).send({ error: "text is required" });
      if (text.length > 500) {
        return reply.code(400).send({ error: "text must be at most 500 characters" });
      }

      try {
        const { parseEventText } = await import("../event-parse.js");
        const event = await parseEventText(userId, text);
        return { event };
      } catch (err) {
        // The daily cost cap is not a transient failure: answer it like every
        // other LLM surface (429 + code), with no alert.
        const capped = costCapRefusal(err);
        if (capped) return reply.code(COST_CAP_HTTP_STATUS).send(capped);
        // Facts only: the provider's error can quote the text, which may be
        // pasted mail.
        const label = "[CALENDAR] parse-event failed";
        logLlmFailure(label, err, { level: "error", ids: { userId } });
        captureLlmFailure(label, err, { tags: { scope: "calendar.parse_event", userId } });
        return reply.code(502).send({ error: "Could not parse the text right now" });
      }
    },
  );

  // Create event (local + Google Calendar sync)
  app.post("/", { preHandler: requireEntitledForGuests }, async (request, reply) => {
    const userId = getUserId(request);
    const { title, description, location, meetingLink, color, allDay } = request.body as {
      title: string;
      description?: string;
      startTime: string;
      endTime: string;
      location?: string;
      meetingLink?: string;
      color?: string;
      allDay?: boolean;
    };
    let { startTime, endTime } = request.body as { startTime: string; endTime: string };
    const rawBody = (request.body ?? {}) as Record<string, unknown>;

    // D2: all-day arrives as dates (or a full ISO read in the user's zone)
    // and is written as dates with an exclusive end.
    if (allDay === true && typeof startTime === "string" && typeof endTime === "string") {
      const dates = await allDayDates(userId, startTime, endTime);
      if (!dates) return reply.code(400).send({ error: "startTime must be an ISO date-time" });
      startTime = dates.startDate;
      endTime = dates.endDate;
    }

    // A create must carry all three; the shared check judges what it sees.
    const invalid = eventWriteError({
      title: title ?? "",
      startTime: startTime ?? "",
      endTime: endTime ?? "",
    });
    if (invalid) return reply.code(400).send({ error: invalid });

    let reminderMinutes: number | undefined;
    if (rawBody.reminderMinutes !== undefined && rawBody.reminderMinutes !== null) {
      reminderMinutes = parseReminderMinutes(rawBody.reminderMinutes);
      if (reminderMinutes === undefined) {
        return reply
          .code(400)
          .send({ error: "reminderMinutes must be a whole number from 0 to 40320" });
      }
    }

    let draftId: string | null = null;
    if (rawBody.draftId !== undefined && rawBody.draftId !== null) {
      draftId = parseDraftId(rawBody.draftId);
      if (!draftId) return reply.code(400).send({ error: "draftId is invalid" });
    }

    // CALENDAR_V2: calendarRef / timeZone / attendees / sendInvites.
    if (calendarV2OpenTo(userId) && hasV2Fields(rawBody)) {
      const fields = parseV2Fields(rawBody);
      if (typeof fields === "string") return reply.code(400).send({ error: fields });
      return createEventV2(
        reply,
        userId,
        {
          title,
          description,
          startTime,
          endTime,
          location,
          meetingLink,
          color,
          allDay: allDay === true,
        },
        fields,
        { draftId, reminderMinutes },
      );
    }

    // Team mode P2: invitees from the human-approved draft. Validated here —
    // this endpoint is the approval gate that actually sends invitations.
    const rawAttendees = rawBody.attendees;
    const attendees = Array.isArray(rawAttendees)
      ? [
          ...new Set(
            rawAttendees
              .filter((a): a is string => typeof a === "string")
              .map((a) => a.trim().toLowerCase())
              .filter((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)),
          ),
        ].slice(0, 20)
      : [];

    const create = async () =>
      (
        await createUserCalendarEvent(userId, {
          title,
          description,
          startTime,
          endTime,
          location,
          meetingLink,
          color,
          allDay: allDay === true,
          attendees,
          ...(reminderMinutes !== undefined ? { reminderMinutes } : {}),
          ...(draftId ? { chatDraftId: draftId } : {}),
        })
      ).event;

    if (!draftId) return create();
    // A chat card: one event per draft, however often Save is tapped (R6).
    let saved: DraftSave;
    try {
      saved = await saveDraftOnce(userId, draftId, create);
    } catch (err) {
      if (err instanceof DraftKindMismatch) return reply.code(400).send(DRAFT_MISMATCH);
      throw err;
    }
    return saved.duplicate ? { ...saved.event, duplicate: true } : saved.event;
  });

  // Update event. With a chat card's `draftId` the
  // card's stored change is applied (once, and only to the event it showed).
  app.patch("/:id", { preHandler: requireEntitledForGuests }, async (request, reply) => {
    const uid = getUserId(request);
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (body.draftId === undefined || body.draftId === null) {
      return patchEvent(reply, uid, id, body);
    }
    const draftId = parseDraftId(body.draftId);
    if (!draftId) return reply.code(400).send({ error: "draftId is invalid" });
    return applyChangeDraft(reply, uid, id, draftId, "update", async (found) => {
      const change = changeDraftBody(found.draft.changes);
      if (!change) return reply.code(400).send({ error: "The card changes nothing" });
      return patchEvent(reply, uid, id, change);
    });
  });

  // Delete event (local + Google Calendar sync); never mails a guest.
  // ?draftId= applies a chat delete card (once, and only to the event it showed).
  app.delete("/:id", async (request, reply) => {
    const userId = getUserId(request);
    const { id } = request.params as { id: string };
    const rawDraftId = ((request.query ?? {}) as { draftId?: unknown }).draftId;
    if (rawDraftId === undefined) return deleteEventRoute(reply, userId, id);
    const draftId = parseDraftId(rawDraftId);
    if (!draftId) return reply.code(400).send({ error: "draftId is invalid" });
    return applyChangeDraft(reply, userId, id, draftId, "delete", () =>
      deleteEventRoute(reply, userId, id),
    );
  });

  // Sync from Google Calendar
  app.post("/sync", async (request) => {
    const uid = getUserId(request);

    // The session resolves CLIENT_ID/SECRET-backed credentials (automatic token refresh).
    const session = await connectPrimaryCalendar(uid);
    if (!session) {
      return { error: "Google not connected", code: "PROVIDER_AUTH_FAILED", synced: 0 };
    }

    try {
      // The user's stored timezone is passed both to Google (canonicalize the
      // response) AND to the defensive parser for naive strings, which together
      // remove the "naive dateTime gets parsed as server-local UTC" failure mode
      // that caused the 2026-06-04 ±N-hour shift.
      const userTimezone = await readSyncTimezone(uid);
      const synced = await syncPrimaryCalendarWindow(session, uid, userTimezone);
      return { success: true, synced };
    } catch (err) {
      if (isGoogleAuthError(err)) {
        await markGoogleTokenForReconnect(uid);
        return {
          error: "Google not connected. Please reconnect your Google account.",
          code: "PROVIDER_AUTH_FAILED",
          synced: 0,
        };
      }
      // The log gets facts (the status among them) and the client a code and
      // its fixed sentence, never the API's message or its `errors` list,
      // which can quote an event (public-failure.ts).
      logDbFailure("[CALENDAR SYNC] Failed", err, { level: "error", ids: { userId: uid } });
      return { ...publicFailure(err, "googleCalendar"), synced: 0 };
    }
  });

  // Today's schedule summary
  app.get("/today/summary", async (request) => {
    const uid = getUserId(request);

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const events = dedupeCalendarEvents(
      await prisma.calendarEvent.findMany({
        where: {
          userId: uid,
          startTime: { gte: todayStart, lte: todayEnd },
          ...calendarSourceScope(),
        },
        orderBy: { startTime: "asc" },
      }),
    );

    const now = new Date();
    const upcoming = events.filter((e: { startTime: Date }) => e.startTime > now);
    const current = events.find(
      (e: { startTime: Date; endTime: Date }) => e.startTime <= now && e.endTime > now,
    );

    // One label lookup for the current event and the upcoming ones together.
    const shown = [...(current ? [current] : []), ...upcoming].map(withReadOnlyFlag);
    const labelled = await withSourceLabels(uid, shown);
    const labelledCurrent = current ? (labelled[0] ?? null) : null;
    const labelledUpcoming = current ? labelled.slice(1) : labelled;
    return {
      total: events.length,
      current: labelledCurrent,
      upcoming: labelledUpcoming,
      nextEvent: labelledUpcoming[0] || null,
    };
  });
}
