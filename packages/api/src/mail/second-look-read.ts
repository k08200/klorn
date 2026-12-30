/**
 * The notes of one opened mail (mail/second-look.ts), with what they need looked
 * up. One read of the stored facts for every mail; anything more only when the
 * mail's own words, or a suspicion in those facts, call for it. No model call.
 */

import type { SecondLookNote } from "@klorn/contract";
import { mailSecondLookOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { findAttentionFacts, type StoredFacts } from "../judge/v3/facts-store.js";
import { calendarSourceScope } from "../pim/calendar-scope.js";
import { captureDbFailure } from "../report-db-failure.js";
import { gmailHasFile } from "./gmail-file-parts.js";
import { isStranger } from "./mail-caution.js";
import { hasAnyMailWith, historyIsComplete, isGmailId } from "./mail-history.js";
import { secondLookNotes, wantedChecks } from "./second-look.js";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** A meeting this close to the hour the mail names is the same one. */
const SAME_HOUR_MS = 30 * MINUTE_MS;
/** Events this near prove that the user keeps a calendar here at all. */
const CALENDAR_IN_USE_DAYS = 30;
const PEOPLE: ReadonlySet<string> = new Set(["personal", "work_thread", "meeting"]);

export interface SecondLookRow {
  id: string;
  gmailId: string;
  threadId: string | null;
  linkedInboxAccountId: string | null;
  from: string;
  subject: string;
  body: string | null;
  snippet: string | null;
  htmlBody: string | null;
  labels: readonly string[];
  receivedAt: Date;
  listUnsubscribeUrl: string | null;
  listUnsubscribeMailto: string | null;
}

/**
 * The one hour the mail names as settled, still ahead; null for none, several, or
 * a past one. Settled by its own words, or because a person names an hour and
 * asks nothing: no question, and no answer, decision or attendance wanted.
 */
function meetingAhead(
  facts: StoredFacts["facts"],
  wanted: { settledMeeting: boolean; question: boolean },
  now: Date,
): Date | null {
  const told =
    facts !== null &&
    PEOPLE.has(facts.kind) &&
    !facts.event?.hasInvite &&
    !wanted.question &&
    !facts.asks.some(({ kind }) => kind === "reply" || kind === "decide" || kind === "attend");
  if (!wanted.settledMeeting && !told) return null;
  const times = facts?.event?.proposedTimes ?? [];
  const at = times.length === 1 ? new Date(times[0]) : null;
  return at && at.getTime() > now.getTime() ? at : null;
}

/** `at` when the user keeps a calendar here and it has nothing at that hour. */
async function unknownToCalendar(userId: string, at: Date | null): Promise<Date | null> {
  if (!at) return null;
  const near = (ms: number) => new Date(at.getTime() + ms);
  const [then, any] = await Promise.all([
    prisma.calendarEvent.findFirst({
      where: {
        userId,
        allDay: false,
        ...calendarSourceScope(),
        startTime: { lte: near(SAME_HOUR_MS), gte: near(-DAY_MS) },
        endTime: { gte: near(-SAME_HOUR_MS) },
      },
      select: { id: true },
    }),
    prisma.calendarEvent.findFirst({
      where: {
        userId,
        allDay: false,
        ...calendarSourceScope(),
        startTime: {
          gte: near(-CALENDAR_IN_USE_DAYS * DAY_MS),
          lte: near(CALENDAR_IN_USE_DAYS * DAY_MS),
        },
      },
      select: { id: true },
    }),
  ]);
  return !then && any ? at : null;
}

/**
 * True unless Gmail itself says that the mail carries no file. Other providers'
 * rows prove nothing: a failed listing (Outlook, IMAP) and mail to a Klorn
 * address (klorn-inbound-map.ts) are stored without any.
 */
async function fileIsThere(userId: string, mail: SecondLookRow): Promise<boolean> {
  if (!isGmailId(mail.gmailId)) return true;
  return (await gmailHasFile(userId, mail)) !== false;
}

/** Empty, without a query, while the flag is closed; a failed read shows no note. */
export async function secondLookFor(
  userId: string,
  mail: SecondLookRow,
  hasFile: boolean,
  now = new Date(),
): Promise<SecondLookNote[]> {
  if (!mailSecondLookOpenTo(userId)) return [];
  const wanted = wantedChecks({
    subject: mail.subject,
    body: mail.body ?? mail.snippet,
    html: mail.htmlBody,
    labels: mail.labels,
    list: Boolean(mail.listUnsubscribeUrl || mail.listUnsubscribeMailto),
  });
  try {
    const stored = await findAttentionFacts(userId, "EMAIL", mail.id);
    const facts = stored?.facts ?? null;
    const suspected = facts?.risk.includes("phishing_suspect") ?? false;
    const [suspectedStranger, noMailFound, historyComplete, file, unknownMeetingAt] =
      await Promise.all([
        suspected ? isStranger(userId, mail) : false,
        wanted.claimsPast || wanted.giftCards
          ? hasAnyMailWith(userId, mail).then((any) => !any)
          : false,
        wanted.claimsPast ? historyIsComplete(userId, mail) : false,
        wanted.missingFile && !hasFile ? fileIsThere(userId, mail) : true,
        unknownToCalendar(userId, meetingAhead(facts, wanted, now)),
      ]);
    return secondLookNotes(wanted, {
      hasFile: hasFile || file,
      suspectedStranger,
      noMailFound,
      historyComplete,
      unknownMeetingAt,
    });
  } catch (err) {
    captureDbFailure("[EMAIL] second look failed", err, {
      tags: { scope: "email.second_look" },
      extra: { userId, emailId: mail.id },
    });
    return [];
  }
}

/** A note after which no ready-made answer is offered: first find out who this is. */
export function holdsAnswers(notes: readonly SecondLookNote[]): boolean {
  return notes.some(({ kind }) => kind === "scamAsk" || kind === "claimsPast");
}
