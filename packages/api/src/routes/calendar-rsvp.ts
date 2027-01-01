/**
 * Answering invitations (mobile stage 2c) — behind CALENDAR_RSVP_ENABLED (OFF by
 * default, cohort-capable):
 *
 *   GET  /api/calendar/:id/rsvp              -> CalendarRsvpStatus
 *     Whether the event takes an answer from Klorn and the user's current one,
 *     read live from Google (the row stores no guest list).
 *
 *   POST /api/calendar/:id/rsvp {response}   -> CalendarRsvpStatus
 *     Accept / Maybe / Decline: sets the user's own attendee entry.
 *
 * Primary Google calendar only: a local row, another provider's row and a linked
 * account's row (read-only, calendar.readonly) answer `canRsvp: false`. Nobody is
 * emailed (sendUpdates "none"): the answer is the user's own status on the event,
 * which the organizer sees on the guest list and the user can change again at any
 * time, so it is not a floor action (judge/attention-floor.ts) and mints no
 * receipt. A decline removes the row at once when CALENDAR_HIDE_DECLINED_ENABLED
 * is on, as the next sync would.
 *
 * While the flag is off both routes answer an unregistered route's 404, even
 * unauthenticated (darkRouteGate); in cohort mode a user outside it gets the same
 * 404 after authentication (cohortGate).
 */

import type { CalendarRsvpAnswer, CalendarRsvpStatus } from "@klorn/contract";
import type { CalendarEvent } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess, requirePaidUntilNewPlans } from "../billing/entitlement-guard.js";
import { CALENDAR_RSVP_FLAGS, calendarHideDeclinedEnabled, calendarRsvpLive } from "../config.js";
import { prisma } from "../db.js";
import { isGoogleAuthError, markGoogleTokenForReconnect } from "../mail/gmail.js";
import { removeCancelledGoogleEventRows } from "../pim/calendar-cancellation.js";
import { connectPrimaryCalendar } from "../pim/calendar-providers/dispatch.js";
import type { CalendarSession, SelfInvitation } from "../pim/calendar-providers/types.js";
import { isCalendarRowVisible } from "../pim/calendar-scope.js";
import { locateEventCalendar } from "../pim/calendar-targets.js";
import { publicFailure } from "../public-failure.js";
import { logDbFailure } from "../report-db-failure.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const ANSWERS: readonly CalendarRsvpAnswer[] = ["accepted", "tentative", "declined"];

/** The body's answer, or null for anything else. */
export function parseRsvpAnswer(body: unknown): CalendarRsvpAnswer | null {
  const value = (body as { response?: unknown } | null)?.response;
  return typeof value === "string" && (ANSWERS as readonly string[]).includes(value)
    ? (value as CalendarRsvpAnswer)
    : null;
}

/** The status a guest-list read gives. Exported for tests. */
export function rsvpStatusOf(invitation: SelfInvitation): CalendarRsvpStatus {
  if (invitation.organizer) {
    return { canRsvp: false, response: null, unavailable: "organizer" };
  }
  if (!invitation.invited) {
    return { canRsvp: false, response: null, unavailable: "not_invited" };
  }
  return { canRsvp: true, response: invitation.response };
}

const NOT_WRITABLE: CalendarRsvpStatus = {
  canRsvp: false,
  response: null,
  unavailable: "not_writable",
};

/**
 * A row the primary Google calendar can answer for: it carries a Google event id and
 * no linked account (readers key on sourceAccountId, never a provider name).
 */
function onPrimaryGoogle(row: CalendarEvent): row is CalendarEvent & { googleId: string } {
  // googleId is the Google key, set on Google rows only; a linked row is read-only.
  return Boolean(row.googleId) && row.sourceAccountId === null;
}

type Located =
  | { kind: "reply"; sent: FastifyReply }
  | { kind: "not_writable" }
  | {
      kind: "found";
      row: CalendarEvent & { googleId: string };
      session: CalendarSession;
      calendarId: string;
      invitation: SelfInvitation;
    };

async function handleProviderError(userId: string, err: unknown): Promise<void> {
  if (isGoogleAuthError(err)) await markGoogleTokenForReconnect(userId);
}

/**
 * The user's row, the calendar holding it and their place on its guest list, or
 * the reply already sent (404 for a row that is missing, hidden, another user's,
 * or gone from Google; 502 for a provider failure).
 */
async function locate(reply: FastifyReply, userId: string, id: string): Promise<Located> {
  const row = await prisma.calendarEvent.findUnique({ where: { id } });
  // Another user's id gets the same 404 as a missing one: no answer says it exists.
  if (!row || !isCalendarRowVisible(row) || row.userId !== userId) {
    return { kind: "reply", sent: reply.code(404).send({ error: "Event not found" }) };
  }
  if (!onPrimaryGoogle(row)) return { kind: "not_writable" };
  const session = await connectPrimaryCalendar(userId);
  if (!session?.readInvitation || !session.answerInvitation) return { kind: "not_writable" };
  try {
    // The stored calendar (when the row knows it) is asked first: no probing.
    const calendarId = await locateEventCalendar(
      session,
      row.googleId,
      row.calendarId ?? undefined,
    );
    const invitation = calendarId ? await session.readInvitation(calendarId, row.googleId) : null;
    if (!calendarId || !invitation) {
      return {
        kind: "reply",
        sent: reply.code(404).send({ error: "Event not found on your calendars" }),
      };
    }
    return { kind: "found", row, session, calendarId, invitation };
  } catch (err) {
    await handleProviderError(userId, err);
    logDbFailure("[CALENDAR] rsvp read failed", err, { level: "error", ids: { userId } });
    return { kind: "reply", sent: reply.code(502).send(publicFailure(err, "googleCalendar")) };
  }
}

/** After a decline: drop the row now, as the next sync would. Fail-soft. */
async function removeDeclinedRow(userId: string, googleId: string): Promise<boolean> {
  if (!calendarHideDeclinedEnabled()) return false;
  try {
    const { removed } = await removeCancelledGoogleEventRows(
      userId,
      null,
      { externalIds: [googleId], seriesIds: [] },
      new Date(),
    );
    return removed > 0;
  } catch (err) {
    // The answer is already on Google; the next sync removes the row.
    logDbFailure("[CALENDAR] rsvp declined-row removal failed", err, { ids: { userId } });
    return false;
  }
}

export async function calendarRsvpRoutes(app: FastifyInstance) {
  // onRequest, before any auth hook: dark means indistinguishable from absent.
  app.addHook("onRequest", darkRouteGate(calendarRsvpLive));
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", cohortGate(CALENDAR_RSVP_FLAGS));

  app.get(
    "/:id/rsvp",
    { preHandler: requireAppAccess, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const found = await locate(reply, userId, id);
      if (found.kind === "reply") return found.sent;
      if (found.kind === "not_writable") return NOT_WRITABLE;
      return rsvpStatusOf(found.invitation);
    },
  );

  app.post(
    "/:id/rsvp",
    {
      preHandler: requirePaidUntilNewPlans,
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const answer = parseRsvpAnswer(request.body);
      if (!answer) {
        return reply
          .code(400)
          .send({ error: "response must be one of accepted, tentative, declined" });
      }
      const { id } = request.params as { id: string };
      const found = await locate(reply, userId, id);
      if (found.kind === "reply") return found.sent;
      const status = found.kind === "found" ? rsvpStatusOf(found.invitation) : NOT_WRITABLE;
      if (found.kind !== "found" || !status.canRsvp) {
        return reply.code(409).send({
          error: "This event does not take an answer from Klorn.",
          code: "RSVP_UNAVAILABLE",
          unavailable: status.unavailable,
        });
      }
      const { row, session, calendarId } = found;
      let answered: boolean;
      try {
        answered = (await session.answerInvitation?.(calendarId, row.googleId, answer)) ?? false;
      } catch (err) {
        await handleProviderError(userId, err);
        logDbFailure("[CALENDAR] rsvp write failed", err, { level: "error", ids: { userId } });
        return reply.code(502).send(publicFailure(err, "googleCalendar"));
      }
      if (!answered) {
        return reply.code(404).send({ error: "Event not found on your calendars" });
      }
      const removed = answer === "declined" ? await removeDeclinedRow(userId, row.googleId) : false;
      const body: CalendarRsvpStatus = { canRsvp: true, response: answer, removed };
      return body;
    },
  );
}
