/**
 * Mail the user wrote first and nobody has answered. No mail came in, so it is no matter of
 * MailMatter; it still waits for somebody, and every screen counts and shows it under
 * Waiting, from this one query.
 */

import type { SentMatter } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import type { InboxScope } from "../judge/email-lanes.js";
import { type WaitingOnItem, waitingOnThreads } from "../mail/sent-messages.js";
import { getUserTimeZone } from "../user-timezone.js";
import { threadKeyOf } from "./matters.js";
import { silentSince, whyLine } from "./why.js";
import { afterWorkingDays } from "./working-days.js";

/** Afterwards nobody expects an answer any more (sent-messages.ts). */
const WINDOW_DAYS = 30;
const MOST_SHOWN = 50;

/** One row per conversation: the user's last mail in it. */
export function sentOnlySql(userId: string, scope: InboxScope): Prisma.Sql {
  const inbox =
    scope.kind === "linked"
      ? Prisma.sql`AND s."inbox" = ${scope.id}`
      : scope.kind === "primary"
        ? Prisma.sql`AND s."inbox" = 'primary'`
        : Prisma.empty;
  return Prisma.sql`
    SELECT DISTINCT ON (s."inbox", s."threadId")
           s."gmailId", s."threadId", s."to", s."subject", s."sentAt", s."inbox"
    FROM "SentMessage" s JOIN "User" u ON u."id" = s."userId"
    WHERE s."userId" = ${userId}
      AND s."sentAt" >= (now() AT TIME ZONE 'UTC') - make_interval(days => ${WINDOW_DAYS}::int)
      AND s."threadId" IS NOT NULL
      AND COALESCE(s."origin", 'user') NOT IN ('unsubscribe', 'auto_reply')
      AND s."to" <> '' AND strpos(lower(s."to"), lower(u."email")) = 0
      ${inbox}
      AND NOT EXISTS (
        SELECT 1 FROM "EmailMessage" e
        WHERE e."userId" = s."userId" AND e."threadId" = s."threadId"
          AND COALESCE(e."linkedInboxAccountId", 'primary') = s."inbox")
    ORDER BY s."inbox", s."threadId", s."sentAt" DESC`;
}

/** For the waiting list, the longest wait first. */
export async function sentOnly(
  userId: string,
  scope: InboxScope,
  language: string | null,
  now = new Date(),
): Promise<SentMatter[]> {
  if (scope.kind === "unknown") return [];
  const [rows, timeZone] = await Promise.all([
    prisma.$queryRaw<
      Array<{ gmailId: string; to: string; subject: string; sentAt: Date; inbox: string }>
    >(Prisma.sql`
      SELECT * FROM (${sentOnlySql(userId, scope)}) sent ORDER BY "sentAt" LIMIT ${MOST_SHOWN}`),
    getUserTimeZone(userId),
  ]);
  return rows.map(({ gmailId, to, subject, sentAt, inbox }) => ({
    gmailId,
    to,
    subject,
    inbox,
    sentAt: sentAt.toISOString(),
    why:
      afterWorkingDays(sentAt, timeZone) <= now
        ? silentSince(sentAt, timeZone, language)
        : whyLine("wrote", language),
  }));
}

/**
 * The user's own mails Home shows as waiting: those whose conversation stands under Waiting
 * in Mail, so that no person is in one and not in the other.
 */
export async function sentWaiting(userId: string, now = new Date()): Promise<WaitingOnItem[]> {
  const items = await waitingOnThreads(userId, { minDays: 0, now });
  if (items.length === 0) return [];
  const keyOf = (item: WaitingOnItem) =>
    threadKeyOf({
      id: "",
      threadId: item.threadId,
      linkedInboxAccountId: item.inbox === "primary" ? null : item.inbox,
    });
  const [threads, alone] = await Promise.all([
    prisma.mailMatterThread.findMany({
      where: { userId, threadKey: { in: items.map(keyOf) } },
      select: {
        threadKey: true,
        matter: { select: { state: true, comesBackAt: true, laterUntil: true } },
      },
    }),
    prisma.$queryRaw<Array<{ gmailId: string }>>(Prisma.sql`
      SELECT "gmailId" FROM (${sentOnlySql(userId, { kind: "all" })}) sent`),
  ]);
  const waits = new Set(
    threads
      .filter(
        ({ matter }) =>
          matter.state === "waiting" &&
          !(matter.comesBackAt && matter.comesBackAt <= now) &&
          !(matter.laterUntil && matter.laterUntil > now),
      )
      .map(({ threadKey }) => threadKey),
  );
  const first = new Set(alone.map(({ gmailId }) => gmailId));
  return items.filter((item) => first.has(item.gmailId) || waits.has(keyOf(item)));
}
