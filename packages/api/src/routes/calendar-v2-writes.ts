/**
 * The CALENDAR_V2 half of POST /api/calendar and PATCH /api/calendar/:id
 * (calendar redesign Phase 0, docs/design/redesign-2026-12/calendar.md §11):
 * `calendarRef`, `timeZone`, `attendees`, `sendInvites`, `sourceEmailId`.
 *
 * routes/calendar.ts calls in here only for a user the flag is open to, and
 * only when the request carries one of those fields (or, for an edit or a
 * delete, when the event is on Google: it may live in a calendar other than the
 * primary one). Everything else keeps the older path byte for byte.
 *
 * Backward compatible defaults: no calendarRef = the source mail's inbox
 * account's calendar, else the primary one; no sendInvites = invitations exactly
 * when attendees are given (what the team-mode draft always did), and none when
 * there are none.
 *
 * Invitations are a real-world action (decision Q5): the write that sends them
 * mints an ActionReceipt (`send_invites`) first, verifies the provider payload
 * against it, and settles it with the outcome (pim/calendar-invite-receipt.ts).
 * A receipt that cannot be written refuses the whole write (503, nothing sent).
 */

import type { CalendarRef, CalendarWriteMeta } from "@klorn/contract";
import type { CalendarEvent } from "@prisma/client";
import type { FastifyReply } from "fastify";
import { prisma } from "../db.js";
import { ActionReceiptMismatchError, sendInvitesPayloadHash } from "../judge/attention-floor.js";
import { upsertAttentionForCalendarEvent } from "../judge/attention-mirror.js";
import { isGoogleAuthError, markGoogleTokenForReconnect } from "../mail/gmail.js";
import {
  createEventInCalendar,
  deleteEventInCalendar,
  updateEventInCalendar,
} from "../pim/calendar.js";
import {
  INVITE_RECEIPT_UNAVAILABLE_MESSAGE,
  type InvitePayload,
  type InviteReceiptHandle,
  inviteReceiptWire,
  recordInviteReceipt,
  settleInviteReceipt,
  verifyInvitesOrRefuse,
} from "../pim/calendar-invite-receipt.js";
import { connectPrimaryCalendar } from "../pim/calendar-providers/dispatch.js";
import type {
  CalendarCreateInput,
  CalendarEventPatch,
  CalendarSession,
} from "../pim/calendar-providers/types.js";
import {
  inboxAccountOfEmail,
  locateEventCalendar,
  PRIMARY_CALENDAR_ID,
  parseCalendarRef,
  primaryRef,
  resolveWriteTarget,
} from "../pim/calendar-targets.js";
import { publicFailure } from "../public-failure.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { parseTimeZoneInput } from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";
import {
  ChatDraftAlreadySaved,
  DRAFT_MISMATCH,
  DraftKindMismatch,
  type DraftSave,
  insertUserCalendarRow,
  isUniqueViolation,
  saveDraftOnce,
} from "./calendar.js";

/** The most invitees one write takes (the older route's cap, now refused instead of cut). */
export const MAX_ATTENDEES = 20;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;
const HASH_HEX = /^[0-9a-f]{64}$/;

/** The request fields this module reads. */
export const V2_FIELDS = [
  "calendarRef",
  "timeZone",
  "sendInvites",
  "sourceEmailId",
  "approvedPayloadHash",
] as const;

/** True when a body carries a CALENDAR_V2 field (attendee objects count: the older shape is strings). */
export function hasV2Fields(body: Record<string, unknown>): boolean {
  if (V2_FIELDS.some((field) => body[field] !== undefined)) return true;
  return Array.isArray(body.attendees) && body.attendees.some((a) => typeof a === "object");
}

export interface V2Fields {
  calendarRef: CalendarRef | undefined;
  timeZone: string | undefined;
  /** undefined when the body has no attendees field. */
  attendees: string[] | undefined;
  sendInvites: boolean | undefined;
  sourceEmailId: string | undefined;
  approvedPayloadHash: string | undefined;
}

/** Shape-check the CALENDAR_V2 fields; a string is the 400 to answer. */
export function parseV2Fields(body: Record<string, unknown>): V2Fields | string {
  const calendarRef = parseCalendarRef(body.calendarRef);
  if (calendarRef === null) return "calendarRef must be {account, calendarId}";

  let timeZone: string | undefined;
  if (body.timeZone !== undefined) {
    const parsed = parseTimeZoneInput(body.timeZone);
    if (!parsed) return "timeZone must be an IANA time zone";
    timeZone = parsed;
  }

  let attendees: string[] | undefined;
  if (body.attendees !== undefined) {
    if (!Array.isArray(body.attendees)) return "attendees must be a list";
    const list: string[] = [];
    for (const item of body.attendees) {
      const raw =
        typeof item === "string"
          ? item
          : item &&
              typeof item === "object" &&
              typeof (item as { email?: unknown }).email === "string"
            ? (item as { email: string }).email
            : null;
      const address = raw?.trim().toLowerCase() ?? "";
      if (!address || address.length > MAX_EMAIL_LENGTH || !EMAIL.test(address)) {
        return "attendees must be email addresses";
      }
      list.push(address);
    }
    attendees = [...new Set(list)];
    if (attendees.length > MAX_ATTENDEES) return `At most ${MAX_ATTENDEES} attendees`;
  }

  if (body.sendInvites !== undefined && typeof body.sendInvites !== "boolean") {
    return "sendInvites must be true or false";
  }
  const sendInvites = body.sendInvites as boolean | undefined;
  if (sendInvites === true && (attendees ?? []).length === 0) {
    return "sendInvites needs at least one attendee";
  }

  let sourceEmailId: string | undefined;
  if (body.sourceEmailId !== undefined) {
    if (typeof body.sourceEmailId !== "string" || !body.sourceEmailId.trim()) {
      return "sourceEmailId must be an email id";
    }
    sourceEmailId = body.sourceEmailId.trim().slice(0, 200);
  }

  let approvedPayloadHash: string | undefined;
  if (body.approvedPayloadHash !== undefined) {
    if (typeof body.approvedPayloadHash !== "string" || !HASH_HEX.test(body.approvedPayloadHash)) {
      return "approvedPayloadHash must be a sha256 hex digest";
    }
    approvedPayloadHash = body.approvedPayloadHash;
  }

  return { calendarRef, timeZone, attendees, sendInvites, sourceEmailId, approvedPayloadHash };
}

/** Whether this write emails its attendees: said outright, else the older rule. */
export function willSendInvites(fields: Pick<V2Fields, "attendees" | "sendInvites">): boolean {
  const count = (fields.attendees ?? []).length;
  if (count === 0) return false;
  return fields.sendInvites ?? true;
}

function refString(ref: CalendarRef): string {
  return `${ref.account}/${ref.calendarId}`;
}

/** The invitation payload of a provider create, as the floor hashes it. */
export function invitePayloadOfCreate(ref: CalendarRef, input: CalendarCreateInput): InvitePayload {
  return {
    calendar: refString(ref),
    title: input.summary,
    startTime: input.startTime,
    endTime: input.endTime,
    timeZone: input.timeZone,
    allDay: input.allDay,
    location: input.location ?? null,
    description: input.description ?? null,
    attendees: input.attendees ?? [],
  };
}

/** The 502 for a provider failure: a code and its fixed sentence, never the API's message. */
function sendFailure(reply: FastifyReply, err: unknown) {
  return reply.code(502).send(publicFailure(err, "googleCalendar"));
}

async function handleProviderError(userId: string, err: unknown): Promise<void> {
  if (isGoogleAuthError(err)) await markGoogleTokenForReconnect(userId);
}

/**
 * Open the invite receipt, or answer the refusal. `approvedPayloadHash` (the
 * hash the client showed) must match what is about to be sent.
 */
async function openReceipt(
  reply: FastifyReply,
  userId: string,
  payload: InvitePayload,
  approvedPayloadHash: string | undefined,
  emailId: string | null,
): Promise<InviteReceiptHandle | FastifyReply> {
  if (approvedPayloadHash && approvedPayloadHash !== sendInvitesPayloadHash(payload)) {
    return reply.code(409).send({
      error: "The invitation changed after you approved it. Review it and save again.",
      code: "INVITE_PAYLOAD_MISMATCH",
    });
  }
  try {
    return await recordInviteReceipt({ userId, payload, account: "primary", emailId });
  } catch (err) {
    captureDbFailure("[CALENDAR] invite receipt write failed", err, {
      tags: { scope: "calendar.invite-receipt" },
      extra: { userId },
    });
    return reply.code(503).send({ error: INVITE_RECEIPT_UNAVAILABLE_MESSAGE });
  }
}

function isHandle(value: InviteReceiptHandle | FastifyReply): value is InviteReceiptHandle {
  return typeof (value as InviteReceiptHandle).id === "string" && "receipt" in value;
}

/** An instant the provider stored, when it is one; else the request's own value. */
function storedInstant(canonical: string | null | undefined, requested: string, allDay: boolean) {
  if (!allDay && canonical) {
    const parsed = new Date(canonical);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(requested);
}

export interface CreateV2Input {
  title: string;
  description?: string;
  startTime: string;
  endTime: string;
  location?: string;
  meetingLink?: string;
  color?: string;
  allDay: boolean;
}

/** What a chat card adds to a CALENDAR_V2 create (both absent for a plain composer save). */
export interface CreateV2Extras {
  /** The card's id: the save is keyed on (userId, chatDraftId), so it happens once. */
  draftId: string | null;
  /** One popup reminder this many minutes before the start. */
  reminderMinutes: number | undefined;
}

const NO_EXTRAS: CreateV2Extras = { draftId: null, reminderMinutes: undefined };

/** The create answered the reply itself (a refusal or a failure): no event to key the card on. */
class V2CreateAnswered extends Error {
  constructor() {
    super("calendar v2 create answered the reply");
  }
}

/**
 * POST /api/calendar with CALENDAR_V2 fields. Answers the reply itself.
 *
 * With a chat card's `draftId` the whole create runs inside saveDraftOnce,
 * exactly as the older path: an event already saved for the card is returned
 * (`duplicate: true`) before any receipt is opened, so pressing Save again
 * never writes a second event and never sends the invitations again.
 */
export async function createEventV2(
  reply: FastifyReply,
  userId: string,
  base: CreateV2Input,
  fields: V2Fields,
  extras: CreateV2Extras = NO_EXTRAS,
): Promise<unknown> {
  const { draftId } = extras;
  if (!draftId) return createEventV2Once(reply, userId, base, fields, extras);
  let answer: unknown;
  let saved: DraftSave;
  try {
    saved = await saveDraftOnce(userId, draftId, async () => {
      answer = await createEventV2Once(reply, userId, base, fields, extras);
      if (reply.sent) throw new V2CreateAnswered();
      return answer as CalendarEvent;
    });
  } catch (err) {
    if (err instanceof DraftKindMismatch) return reply.code(400).send(DRAFT_MISMATCH);
    if (!(err instanceof V2CreateAnswered)) throw err;
    if (reply.sent) return reply;
    // A second press waited on a first that was refused: say so, write nothing.
    return reply.code(409).send({ error: "The first save did not finish; try again" });
  }
  return saved.duplicate ? { ...saved.event, duplicate: true } : answer;
}

async function createEventV2Once(
  reply: FastifyReply,
  userId: string,
  base: CreateV2Input,
  fields: V2Fields,
  extras: CreateV2Extras,
): Promise<unknown> {
  let emailId: string | null = null;
  let inboxAccount: string | null = null;
  if (fields.sourceEmailId) {
    const source = await inboxAccountOfEmail(userId, fields.sourceEmailId);
    if (!source) return reply.code(404).send({ error: "Email not found" });
    emailId = source.emailId;
    inboxAccount = source.inboxAccount;
  }

  const target = await resolveWriteTarget(userId, fields.calendarRef, inboxAccount);
  if (!target.ok) return reply.code(target.status).send({ error: target.error, code: target.code });

  const invite = willSendInvites(fields);
  const attendees = fields.attendees ?? [];
  const session = target.session;
  if (!session) {
    if (invite || target.ref.calendarId !== PRIMARY_CALENDAR_ID) {
      return reply
        .code(409)
        .send({ error: "Google Calendar is not connected.", code: "CALENDAR_NOT_CONNECTED" });
    }
    // Not connected, nothing to send, the primary calendar: a local row, as the older path.
    const event = await insertRow(userId, base, null, null, PRIMARY_CALENDAR_ID, extras.draftId);
    return { ...event, ...meta(primaryRef(), target.fallback, false, null) };
  }

  const timeZone = fields.timeZone ?? (await getUserTimeZone(userId));
  const input: CalendarCreateInput = {
    summary: base.title,
    description: base.description,
    location: base.location,
    startTime: base.startTime,
    endTime: base.endTime,
    allDay: base.allDay,
    timeZone,
    attendees,
    calendarId: target.ref.calendarId,
    sendUpdates: invite ? "all" : "none",
    ...(extras.reminderMinutes !== undefined ? { reminderMinutes: extras.reminderMinutes } : {}),
  };

  let handle: InviteReceiptHandle | null = null;
  if (invite) {
    const opened = await openReceipt(
      reply,
      userId,
      invitePayloadOfCreate(target.ref, input),
      fields.approvedPayloadHash,
      emailId,
    );
    if (!isHandle(opened)) return opened;
    handle = opened;
    try {
      // The bytes actually handed over, checked against what was approved.
      await verifyInvitesOrRefuse(handle, userId, invitePayloadOfCreate(target.ref, input));
    } catch (err) {
      if (err instanceof ActionReceiptMismatchError) {
        return reply
          .code(409)
          .send({ error: "Invitation refused", code: "INVITE_PAYLOAD_MISMATCH" });
      }
      throw err;
    }
  }

  let written: Awaited<ReturnType<CalendarSession["createEvent"]>>;
  try {
    written = await createEventInCalendar(session, input);
  } catch (err) {
    // An error after the request left may still have sent: UNKNOWN reads "may have gone out".
    if (handle) await settleInviteReceipt(handle, userId, { status: "UNKNOWN" });
    await handleProviderError(userId, err);
    logDbFailure("[CALENDAR] v2 create failed", err, { level: "error", ids: { userId } });
    return sendFailure(reply, err);
  }
  if (handle) {
    await settleInviteReceipt(handle, userId, {
      status: written.eventId ? "SENT" : "UNKNOWN",
      providerMessageId: written.eventId ?? null,
    });
  }

  let event: CalendarEvent;
  try {
    event = await insertRow(
      userId,
      base,
      written.eventId ?? null,
      {
        start: storedInstant(written.canonicalStart, base.startTime, base.allDay),
        end: storedInstant(written.canonicalEnd, base.endTime, base.allDay),
      },
      target.ref.calendarId,
      extras.draftId,
    );
  } catch (err) {
    if (!(err instanceof ChatDraftAlreadySaved)) throw err;
    // Lost the race for this card to another instance: take back the provider
    // copy so the calendar holds one event, not two (as the older path).
    if (written.eventId) {
      try {
        await deleteEventInCalendar(session, written.eventId, target.ref.calendarId);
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
    throw err;
  }
  return {
    ...event,
    ...meta(target.ref, target.fallback, invite, handle ? inviteReceiptWire(handle) : null),
  };
}

function meta(
  calendarRef: CalendarRef,
  calendarFallback: boolean,
  invitesSent: boolean,
  inviteReceipt: CalendarWriteMeta["inviteReceipt"],
): CalendarWriteMeta {
  return { calendarRef, calendarFallback, invitesSent, inviteReceipt };
}

async function insertRow(
  userId: string,
  base: CreateV2Input,
  googleId: string | null,
  instants: { start: Date; end: Date } | null,
  calendarId: string,
  chatDraftId: string | null = null,
): Promise<CalendarEvent> {
  // Through the one user-write insert (C1 guard: it states the row's source).
  try {
    return await insertUserCalendarRow(
      userId,
      { ...base, ...(chatDraftId ? { chatDraftId } : {}) },
      googleId,
      instants ?? undefined,
      calendarId,
    );
  } catch (err) {
    // The (userId, chatDraftId) unique index: another instance saved this card first.
    if (chatDraftId && isUniqueViolation(err)) throw new ChatDraftAlreadySaved();
    throw err;
  }
}

/** What PATCH /:id hands over: the older merged fields plus the CALENDAR_V2 ones. */
export interface PatchV2Input {
  existing: CalendarEvent;
  /** The local update the older path would write (title, description, location, allDay, times). */
  data: Record<string, unknown>;
  title: string | undefined;
  description: string | null | undefined;
  location: string | null | undefined;
  mergedStart: Date;
  mergedEnd: Date;
  timesChanged: boolean;
  allDay: boolean;
}

/**
 * PATCH /api/calendar/:id for a Google event when CALENDAR_V2 is open: the event
 * is found in whichever writable calendar holds it, moved when `calendarRef`
 * names another, and edited there — with the invitation floor when it emails
 * attendees. A provider failure on a plain edit keeps the older rule (the local
 * edit still lands); one on a move or an attendee change refuses (502), since
 * the local row cannot say what happened upstream.
 */
export async function patchEventV2(
  reply: FastifyReply,
  userId: string,
  input: PatchV2Input,
  fields: V2Fields,
): Promise<unknown> {
  const { existing } = input;
  const touchesGuests = fields.attendees !== undefined || fields.sendInvites !== undefined;
  const moves = fields.calendarRef !== undefined;
  const strict = touchesGuests || moves;

  if (!existing.googleId) {
    if (strict) {
      return reply.code(409).send({
        error: "This event is not on a Google calendar.",
        code: "CALENDAR_NOT_CONNECTED",
      });
    }
    return updateRow(existing.id, input.data, primaryRef(), false, null);
  }

  const session = await connectPrimaryCalendar(userId);
  if (!session) {
    if (strict) {
      return reply
        .code(409)
        .send({ error: "Google Calendar is not connected.", code: "CALENDAR_NOT_CONNECTED" });
    }
    return updateRow(existing.id, input.data, primaryRef(), false, null);
  }

  let target: CalendarRef | null = null;
  if (moves) {
    const resolved = await resolveWriteTarget(userId, fields.calendarRef, null);
    if (!resolved.ok) {
      return reply.code(resolved.status).send({ error: resolved.error, code: resolved.code });
    }
    target = resolved.ref;
  }

  let current: string | null;
  try {
    // The stored calendar (when the row knows it) is asked first: no probing.
    current = await locateEventCalendar(
      session,
      existing.googleId,
      target?.calendarId ?? existing.calendarId ?? undefined,
    );
  } catch (err) {
    await handleProviderError(userId, err);
    if (strict) {
      logDbFailure("[CALENDAR] v2 locate failed", err, { level: "error", ids: { userId } });
      return sendFailure(reply, err);
    }
    logDbFailure("[CALENDAR] v2 locate failed, editing primary", err, { ids: { userId } });
    current = PRIMARY_CALENDAR_ID;
  }
  if (current === null) {
    if (strict) {
      return reply.code(404).send({ error: "Event not found on your calendars" });
    }
    current = PRIMARY_CALENDAR_ID;
  }
  const finalCalendar = target?.calendarId ?? current;
  const finalRef: CalendarRef = { account: "primary", calendarId: finalCalendar };

  const invite = willSendInvites({
    attendees: fields.attendees,
    // On an edit, absent means "tell no one" (the provider's default for a patch).
    sendInvites: fields.sendInvites ?? false,
  });
  const timeZone = fields.timeZone ?? (await getUserTimeZone(userId));
  const patch: CalendarEventPatch = {
    ...(input.title !== undefined ? { summary: input.title } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.location !== undefined ? { location: input.location } : {}),
    ...(input.timesChanged || fields.timeZone !== undefined
      ? {
          startTime: input.mergedStart.toISOString(),
          endTime: input.mergedEnd.toISOString(),
          allDay: input.allDay,
        }
      : {}),
    timeZone,
    ...(fields.attendees !== undefined ? { attendees: fields.attendees } : {}),
    calendarId: finalCalendar,
    ...(touchesGuests ? { sendUpdates: invite ? ("all" as const) : ("none" as const) } : {}),
  };

  let handle: InviteReceiptHandle | null = null;
  const payload = (): InvitePayload => ({
    calendar: refString(finalRef),
    title: input.title ?? existing.title,
    startTime: input.mergedStart.toISOString(),
    endTime: input.mergedEnd.toISOString(),
    timeZone,
    allDay: input.allDay,
    location: input.location !== undefined ? input.location : existing.location,
    description: input.description !== undefined ? input.description : existing.description,
    attendees: patch.attendees ?? [],
  });
  if (invite) {
    const opened = await openReceipt(reply, userId, payload(), fields.approvedPayloadHash, null);
    if (!isHandle(opened)) return opened;
    handle = opened;
    try {
      await verifyInvitesOrRefuse(handle, userId, payload());
    } catch (err) {
      if (err instanceof ActionReceiptMismatchError) {
        return reply
          .code(409)
          .send({ error: "Invitation refused", code: "INVITE_PAYLOAD_MISMATCH" });
      }
      throw err;
    }
  }

  try {
    await updateEventInCalendar(
      session,
      existing.googleId,
      patch,
      target ? { from: current, to: target.calendarId } : undefined,
    );
  } catch (err) {
    if (handle) await settleInviteReceipt(handle, userId, { status: "UNKNOWN" });
    await handleProviderError(userId, err);
    if (strict) {
      logDbFailure("[CALENDAR] v2 update failed", err, { level: "error", ids: { userId } });
      return sendFailure(reply, err);
    }
    logDbFailure("[calendar] Google update failed, proceeding with local update", err, {
      ids: { userId },
    });
  }
  if (handle) {
    await settleInviteReceipt(handle, userId, {
      status: "SENT",
      providerMessageId: existing.googleId,
    });
  }
  return updateRow(
    existing.id,
    { ...input.data, calendarId: finalCalendar },
    finalRef,
    invite,
    handle ? inviteReceiptWire(handle) : null,
  );
}

async function updateRow(
  id: string,
  data: Record<string, unknown>,
  ref: CalendarRef,
  invitesSent: boolean,
  receipt: CalendarWriteMeta["inviteReceipt"],
) {
  const event = await prisma.calendarEvent.update({ where: { id }, data });
  await upsertAttentionForCalendarEvent(event);
  return { ...event, ...meta(ref, false, invitesSent, receipt) };
}

/**
 * DELETE /api/calendar/:id for a Google event when CALENDAR_V2 is open: delete
 * it from whichever writable calendar holds it. Returns false when it is in the
 * primary calendar or cannot be located, so the caller keeps its older call.
 */
export async function deleteFromLocatedCalendar(
  userId: string,
  googleId: string,
  storedCalendarId?: string | null,
): Promise<boolean> {
  const session = await connectPrimaryCalendar(userId);
  if (!session) return false;
  try {
    // The row's stored calendar (CalendarEvent.calendarId) is asked first.
    const calendarId = await locateEventCalendar(session, googleId, storedCalendarId ?? undefined);
    if (!calendarId || calendarId === PRIMARY_CALENDAR_ID) return false;
    await deleteEventInCalendar(session, googleId, calendarId);
    return true;
  } catch (err) {
    await handleProviderError(userId, err);
    logDbFailure("[calendar] v2 delete lookup failed, falling back to primary", err, {
      ids: { userId },
    });
    return false;
  }
}
