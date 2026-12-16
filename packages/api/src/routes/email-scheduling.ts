/**
 * The mail reader's Schedule panel (calendar redesign Phase 0, docs/design/
 * redesign-2026-12/calendar.md §6, §11) — behind SCHEDULING_PANEL (OFF by
 * default, cohort-capable):
 *
 *   GET /api/email/:id/scheduling?durationMin=60
 *
 * Reads the times one of the user's own mails proposes and checks each against
 * the user's calendar and, when it is visible, the sender's free/busy. Reads
 * only: "Use this time" is a separate, user-confirmed write (POST /api/calendar).
 *
 * Extraction is the deterministic reader the "Add to calendar" smart action
 * uses (commitment-due.ts spans → event-when.ts), with no model call: every
 * proposed time comes with the sentence it was read from, and wording that names
 * a day but no time (or the reverse) is listed as unresolved, never guessed.
 *
 * Multi-inbox: the mail's inbox account is threaded through. The sender's
 * free/busy is asked through the calendar account of that inbox when one is
 * linked (a colleague's calendar is visible to the work account, not the
 * personal login), else through the primary login; the default calendar for
 * "Use this time" is the inbox account's (pim/calendar-targets.ts).
 */

import type { SchedulingProposal, SchedulingSlot } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { SCHEDULING_PANEL_FLAGS, schedulingPanelLive } from "../config.js";
import { prisma } from "../db.js";
import { extractEmailAddress } from "../mail/email-address.js";
import { getAttendeeBusyByMember } from "../pim/calendar.js";
import {
  calendarActionsForProvider,
  connectPrimaryCalendar,
  listLinkedCalendarAccounts,
} from "../pim/calendar-providers/dispatch.js";
import { isCalendarUnsupported, type PersonFreeBusy } from "../pim/calendar-providers/types.js";
import { readOverlappingTimedEvents } from "../pim/calendar-read.js";
import { defaultRefForInbox, PRIMARY_ACCOUNT } from "../pim/calendar-targets.js";
import { findDueSpans } from "../pim/commitment-due.js";
import { quoteAround, readEventWhen, withClockContext } from "../pim/event-when.js";
import { logDbFailure } from "../report-db-failure.js";
import { localDateTimeToUtc } from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const MINUTE_MS = 60_000;
const MAX_SCAN_CHARS = 4_000;
export const MAX_SCHEDULING_SLOTS = 5;
const MAX_UNRESOLVED = 3;
const MAX_CONFLICTS = 3;
const DEFAULT_DURATION_MIN = 60;
const MIN_DURATION_MIN = 5;
const MAX_DURATION_MIN = 8 * 60;

export interface ProposedTime {
  start: Date;
  end: Date;
  date: string;
  time: string;
  quote: string;
}

export interface UnresolvedTime {
  quote: string;
  question: "date" | "time" | "meridiem" | "when";
}

/**
 * Every time the mail proposes, in reading order, deduplicated, at most
 * MAX_SCHEDULING_SLOTS; plus the wording it could not settle. Pure apart from
 * the clock-free date reading, exported for its tests.
 */
export function readProposedTimes(
  email: { subject: string; body: string | null; receivedAt: Date },
  timeZone: string,
  durationMin: number,
): { times: ProposedTime[]; unresolved: UnresolvedTime[] } {
  const text = `${email.subject}\n\n${email.body ?? ""}`.slice(0, MAX_SCAN_CHARS);
  const ctx = { referenceDate: email.receivedAt, timeZone };
  const times: ProposedTime[] = [];
  const unresolved: UnresolvedTime[] = [];
  const seen = new Set<number>();
  for (const span of findDueSpans(text)) {
    const when = withClockContext(readEventWhen(span.phrase, ctx), text, span);
    const quote = quoteAround(text, span.phrase, span.start);
    if (when.date && when.time) {
      const start = localDateTimeToUtc(when.date, when.time, timeZone);
      if (seen.has(start.getTime()) || times.length >= MAX_SCHEDULING_SLOTS) continue;
      seen.add(start.getTime());
      times.push({
        start,
        end: new Date(start.getTime() + durationMin * MINUTE_MS),
        date: when.date,
        time: when.time,
        quote,
      });
    } else if (when.question && unresolved.length < MAX_UNRESOLVED) {
      unresolved.push({ quote, question: when.question.kind });
    }
  }
  return { times, unresolved };
}

/** The sender's busy blocks over [start, end), through the inbox's calendar account when linked. */
async function senderFreeBusy(
  userId: string,
  inboxAccount: string,
  sender: string,
  start: Date,
  end: Date,
): Promise<PersonFreeBusy["blocks"]> {
  if (inboxAccount !== PRIMARY_ACCOUNT) {
    const inbox = await prisma.linkedInboxAccount.findFirst({
      where: { id: inboxAccount, userId },
      select: { email: true },
    });
    const address = inbox?.email.trim().toLowerCase();
    // The user's own calendar accounts (every provider); the dispatcher picks the code.
    const linked = address
      ? ((await listLinkedCalendarAccounts(userId)).find(
          (a) => a.email.trim().toLowerCase() === address,
        ) ?? null)
      : null;
    if (linked && !linked.needsReconnect) {
      try {
        const session = await calendarActionsForProvider(linked.provider).connect({
          userId,
          linkedAccountId: linked.id,
          linked,
        });
        if (session && !isCalendarUnsupported(session)) {
          const [person] = await session.peopleFreeBusy([sender], {
            timeMin: start.toISOString(),
            timeMax: end.toISOString(),
          });
          if (person?.blocks) return person.blocks;
        }
      } catch (err) {
        // The linked account could not answer; the primary login may still see them.
        logDbFailure("[SCHEDULING] linked sender freebusy failed", err, { ids: { userId } });
      }
    }
  }
  const [viaPrimary] = await getAttendeeBusyByMember(
    userId,
    [sender],
    start.toISOString(),
    end.toISOString(),
  );
  return viaPrimary?.blocks ?? null;
}

function parseDuration(value: unknown): number | null {
  if (value === undefined) return DEFAULT_DURATION_MIN;
  const n = typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : Number.NaN;
  return Number.isInteger(n) && n >= MIN_DURATION_MIN && n <= MAX_DURATION_MIN ? n : null;
}

export async function emailSchedulingRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(schedulingPanelLive));
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireAppAccess);
  app.addHook("preHandler", cohortGate(SCHEDULING_PANEL_FLAGS));

  app.get(
    "/:id/scheduling",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", minLength: 1, maxLength: 200 } },
        },
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { durationMin: { type: "string", maxLength: 4 } },
        },
      },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const durationMin = parseDuration((request.query as { durationMin?: unknown }).durationMin);
      if (durationMin === null) {
        return reply.code(400).send({
          error: `durationMin must be ${MIN_DURATION_MIN}–${MAX_DURATION_MIN} minutes`,
        });
      }
      const email = await prisma.emailMessage.findFirst({
        where: { userId, OR: [{ id }, { gmailId: id }] },
        select: {
          id: true,
          subject: true,
          body: true,
          receivedAt: true,
          from: true,
          fromAddress: true,
          linkedInboxAccountId: true,
        },
      });
      // Another user's id gets the same 404 as a missing one.
      if (!email) return reply.code(404).send({ error: "Email not found" });

      const inboxAccount = email.linkedInboxAccountId ?? PRIMARY_ACCOUNT;
      const timeZone = await getUserTimeZone(userId);
      const { times, unresolved } = readProposedTimes(email, timeZone, durationMin);
      const senderEmail = email.fromAddress || extractEmailAddress(email.from) || null;

      let senderBlocks: PersonFreeBusy["blocks"] = null;
      if (times.length > 0 && senderEmail) {
        const first = Math.min(...times.map((t) => t.start.getTime()));
        const last = Math.max(...times.map((t) => t.end.getTime()));
        senderBlocks = await senderFreeBusy(
          userId,
          inboxAccount,
          senderEmail,
          new Date(first),
          new Date(last),
        );
      }

      const slots: SchedulingSlot[] = [];
      for (const t of times) {
        const conflicts = await readOverlappingTimedEvents(userId, { start: t.start, end: t.end });
        const senderBusy =
          senderBlocks === null
            ? null
            : senderBlocks.some(
                (b) =>
                  Date.parse(b.start) < t.end.getTime() && t.start.getTime() < Date.parse(b.end),
              );
        slots.push({
          start: t.start.toISOString(),
          end: t.end.toISOString(),
          date: t.date,
          time: t.time,
          quote: t.quote,
          mine: {
            status: conflicts.length > 0 ? "conflict" : "free",
            conflicts: conflicts.slice(0, MAX_CONFLICTS).map((c) => ({
              id: c.id,
              title: c.title,
              startTime: c.startTime.toISOString(),
              endTime: c.endTime.toISOString(),
            })),
          },
          sender: { status: senderBusy === null ? "unknown" : senderBusy ? "busy" : "free" },
        });
      }

      const session =
        inboxAccount === PRIMARY_ACCOUNT ? null : await connectPrimaryCalendar(userId);
      const def = await defaultRefForInbox(userId, session, inboxAccount);
      return {
        emailId: email.id,
        inboxAccount,
        timeZone,
        durationMin,
        senderEmail,
        slots,
        unresolved,
        defaultRef: def.ref,
        calendarFallback: def.fallback,
      } satisfies SchedulingProposal;
    },
  );
}
