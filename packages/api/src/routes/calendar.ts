/**
 * Calendar API — Manage events and schedule
 *
 * Provides local calendar events stored in DB + optional Google Calendar sync.
 */
import type { CalendarListResponse } from "@klorn/contract";
import type { CalendarEvent } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess, requireEntitled } from "../billing/entitlement-guard.js";
import { CALENDAR_V2_FLAGS, calendarV2Live, calendarV2OpenTo } from "../config.js";
import { prisma } from "../db.js";
import {
  deleteAttentionForCalendarEvents,
  upsertAttentionForCalendarEvent,
} from "../judge/attention-mirror.js";
import { COST_CAP_HTTP_STATUS, costCapRefusal } from "../llm/cost-cap-refusal.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import { isGoogleAuthError, markGoogleTokenForReconnect } from "../mail/gmail.js";
import {
  createEvent as googleCreateEvent,
  deleteEvent as googleDeleteEvent,
  updateEvent as googleUpdateEvent,
} from "../pim/calendar.js";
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
import { publicFailure } from "../public-failure.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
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

  const event = await insertUserCalendarRow(userId, input, googleId);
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
  >,
  googleId: string | null,
  instants?: { start: Date; end: Date },
  calendarId?: string,
): Promise<CalendarEvent> {
  const event = await prisma.calendarEvent.create({
    data: {
      userId,
      title: input.title,
      description: input.description || null,
      startTime: instants?.start ?? new Date(input.startTime),
      endTime: instants?.end ?? new Date(input.endTime),
      location: input.location || null,
      // Shown as a link and handed to the model: https only, else none.
      meetingLink: safeMeetingLink(input.meetingLink),
      color: input.color || null,
      allDay: input.allDay,
      googleId,
      // Which calendar holds it: the one the write named, else the account's
      // own (the older create writes the primary calendar). A LOCAL row has none.
      calendarId: googleId ? (calendarId ?? PRIMARY_CALENDAR_REF_ID) : null,
      // C1 dual-write: a Google id makes the row GOOGLE, none makes it LOCAL.
      // Never taken from the request body.
      ...eventSourceForGoogleId(googleId),
    },
  });
  await upsertAttentionForCalendarEvent(event);
  return event;
}

export async function calendarRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  // Usable free tier: reading the calendar + conflict/prep views is core free
  // value, so admit any non-hard-walled user. Event writes (create/update/
  // delete) keep their OWN per-route requireEntitled below (calendar_write is
  // Pro). No-op pre-launch.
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
        startTime: { gte: rangeStart, lte: rangeEnd },
        ...calendarSourceScope(),
      },
      orderBy: { startTime: "asc" },
    });

    // An invite in both the primary and a linked calendar is two rows (C2).
    const events = dedupeCalendarEvents(rows).map(withReadOnlyFlag);
    return { events: await withSourceLabels(uid, events) };
  });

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

  // Create event (local + Google Calendar sync) — Pro (calendar_write)
  app.post("/", { preHandler: requireEntitled }, async (request, reply) => {
    const userId = getUserId(request);
    const { title, description, startTime, endTime, location, meetingLink, color, allDay } =
      request.body as {
        title: string;
        description?: string;
        startTime: string;
        endTime: string;
        location?: string;
        meetingLink?: string;
        color?: string;
        allDay?: boolean;
      };
    // A create must carry all three; the shared check judges what it sees.
    const invalid = eventWriteError({
      title: title ?? "",
      startTime: startTime ?? "",
      endTime: endTime ?? "",
    });
    if (invalid) return reply.code(400).send({ error: invalid });

    // CALENDAR_V2: calendarRef / timeZone / attendees / sendInvites.
    const rawBody = (request.body ?? {}) as Record<string, unknown>;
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
      );
    }

    // Team mode P2: invitees from the human-approved draft. Validated here —
    // this endpoint is the approval gate that actually sends invitations.
    const rawAttendees = (request.body as { attendees?: unknown }).attendees;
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

    const { event } = await createUserCalendarEvent(userId, {
      title,
      description,
      startTime,
      endTime,
      location,
      meetingLink,
      color,
      allDay: allDay === true,
      attendees,
    });
    return event;
  });

  // Update event — Pro (calendar_write)
  app.patch("/:id", { preHandler: requireEntitled }, async (request, reply) => {
    const uid = getUserId(request);
    const { id } = request.params as { id: string };
    const existing = await prisma.calendarEvent.findUnique({ where: { id } });
    if (!existing || !isCalendarRowVisible(existing) || existing.userId !== uid) {
      return reply.code(404).send({ error: "Event not found" });
    }
    if (isLinkedCalendarRow(existing)) return reply.code(409).send({ error: LINKED_READ_ONLY });

    const body = request.body as Record<string, unknown>;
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
    const mergedStart =
      typeof body.startTime === "string" ? new Date(body.startTime) : existing.startTime;
    const mergedEnd = typeof body.endTime === "string" ? new Date(body.endTime) : existing.endTime;
    if (mergedEnd.getTime() <= mergedStart.getTime()) {
      return reply.code(400).send({ error: "endTime must be after startTime" });
    }

    // Only allow safe fields — prevent userId/id overwrite
    const data: Record<string, unknown> = {};
    if (typeof title === "string") data.title = title;
    if (body.description !== undefined) data.description = body.description;
    if (body.location !== undefined) data.location = body.location;
    if (body.allDay !== undefined) data.allDay = body.allDay;
    if (typeof body.startTime === "string") data.startTime = mergedStart;
    if (typeof body.endTime === "string") data.endTime = mergedEnd;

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
          timesChanged: typeof body.startTime === "string" || typeof body.endTime === "string",
          allDay: typeof body.allDay === "boolean" ? body.allDay : existing.allDay,
        },
        fields,
      );
    }

    // Push the edit to Google FIRST when the event is synced — the next
    // sync upserts by googleId and would otherwise revert a local-only
    // edit. Best-effort like delete: a Google failure is logged, the local
    // edit still lands (and the sync will re-align it either way).
    if (existing.googleId) {
      try {
        const result = await googleUpdateEvent(uid, existing.googleId, {
          ...(typeof title === "string" ? { summary: title } : {}),
          ...(body.description !== undefined
            ? { description: body.description as string | null }
            : {}),
          ...(body.location !== undefined ? { location: body.location as string | null } : {}),
          ...(typeof body.startTime === "string" || typeof body.endTime === "string"
            ? {
                startTime: mergedStart.toISOString(),
                endTime: mergedEnd.toISOString(),
                allDay: typeof body.allDay === "boolean" ? body.allDay : existing.allDay,
              }
            : {}),
        });
        if ("error" in result) {
          // result.error quotes the API's message; pim/calendar.ts already
          // logged the failure's facts.
          console.warn("[calendar] Google update failed, proceeding with local update");
        }
      } catch (err) {
        logDbFailure("[calendar] Google update threw, proceeding with local update", err, {
          ids: { userId: uid },
        });
        captureDbFailure("[calendar] Google update threw, proceeding with local update", err, {
          tags: { scope: "calendar.update.google-sync" },
          extra: { userId: uid, googleId: existing.googleId },
        });
      }
    }

    const event = await prisma.calendarEvent.update({
      where: { id },
      data,
    });
    await upsertAttentionForCalendarEvent(event);
    return event;
  });

  // Delete event (local + Google Calendar sync) — Pro (calendar_write)
  app.delete("/:id", { preHandler: requireEntitled }, async (request, reply) => {
    const userId = getUserId(request);
    const { id } = request.params as { id: string };
    const event = await prisma.calendarEvent.findUnique({ where: { id } });
    if (!event || !isCalendarRowVisible(event) || event.userId !== userId) {
      return reply.code(404).send({ error: "Event not found" });
    }
    if (isLinkedCalendarRow(event)) return reply.code(409).send({ error: LINKED_READ_ONLY });

    // Delete from Google Calendar if synced. CALENDAR_V2: from whichever
    // writable calendar holds it (an event can be written to a secondary one).
    const deletedElsewhere =
      event.googleId && calendarV2OpenTo(userId)
        ? await deleteFromLocatedCalendar(userId, event.googleId, event.calendarId)
        : false;
    if (event.googleId && !deletedElsewhere) {
      try {
        await googleDeleteEvent(userId, event.googleId);
      } catch (err) {
        // Best-effort: still delete locally. But don't swallow silently — a
        // systemic Google-delete failure (token/quota/API) would otherwise be
        // invisible while events resurface on the next sync.
        logDbFailure("[calendar] Google delete failed, proceeding with local delete", err, {
          ids: { userId },
        });
        captureDbFailure("[calendar] Google delete failed, proceeding with local delete", err, {
          tags: { scope: "calendar.delete.google-sync" },
          extra: { userId, googleId: event.googleId },
        });
      }
    }

    await prisma.calendarEvent.delete({ where: { id } });
    await deleteAttentionForCalendarEvents([id], userId);
    return reply.code(204).send();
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
