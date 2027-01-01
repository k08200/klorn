/**
 * Mail the user wrote first and nobody has answered. Its matter was made as it went out
 * (matters.ts), and no mail came in, so no list of mails has it: every screen counts it and
 * shows it beside them from here.
 */

import type { MailStateView, SentMatter } from "@klorn/contract";
import type { MailMatter } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import type { InboxScope } from "../judge/email-lanes.js";
import { type WaitingOnItem, waitingOnThreads } from "../mail/sent-messages.js";
import { getUserTimeZone } from "../user-timezone.js";
import { sentId, threadKeyOf } from "./matters.js";
import { infoOf } from "./read.js";
import { SHOWN_STATE } from "./state-sql.js";
import { ANSWERED_DAYS } from "./stored.js";

const MOST_SHOWN = 50;

/** The matters, as `mm`, and their mail, as `s`. */
export function sentOnlySql(userId: string, scope: InboxScope): Prisma.Sql {
  const inbox =
    scope.kind === "linked"
      ? Prisma.sql`AND mm."linkedInboxAccountId" = ${scope.id}`
      : scope.kind === "primary"
        ? Prisma.sql`AND mm."linkedInboxAccountId" IS NULL`
        : Prisma.empty;
  return Prisma.sql`
    FROM "MailMatter" mm
    JOIN "SentMessage" s ON s."userId" = mm."userId" AND 'sent:' || s."gmailId" = mm."lastEmailId"
    WHERE mm."userId" = ${userId} AND mm."lastEmailId" LIKE 'sent:%'
      ${inbox}
      -- It asked nothing: after a while nobody is waited for.
      AND NOT (mm."state" = 'waiting' AND mm."comesBackAt" IS NULL
        AND mm."sentAt" < (now() AT TIME ZONE 'UTC') - make_interval(days => ${ANSWERED_DAYS}::int))`;
}

const wire = (
  sent: { gmailId: string; to: string; subject: string; sentAt: Date; inbox: string },
  matter: MailMatter,
  timeZone: string,
  language: string | null,
): SentMatter => ({
  id: matter.lastEmailId,
  gmailId: sent.gmailId,
  to: sent.to,
  subject: sent.subject,
  inbox: sent.inbox,
  sentAt: sent.sentAt.toISOString(),
  mailState: infoOf(matter, 1, new Date(), timeZone, language),
});

/** Those of one state, the longest wait first. */
export async function sentOnly(
  userId: string,
  view: MailStateView,
  scope: InboxScope,
  language: string | null,
): Promise<SentMatter[]> {
  if (scope.kind === "unknown") return [];
  const ids = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT mm."id" AS id ${sentOnlySql(userId, scope)}
      ${view === "all" ? Prisma.empty : Prisma.sql`AND ${SHOWN_STATE} = ${view}`}
    ORDER BY mm."lastMailAt" LIMIT ${MOST_SHOWN}`);
  if (ids.length === 0) return [];
  const matters = await prisma.mailMatter.findMany({
    where: { userId, id: { in: ids.map(({ id }) => id) } },
    orderBy: { lastMailAt: "asc" },
  });
  return withMails(userId, matters, language);
}

async function withMails(
  userId: string,
  matters: readonly MailMatter[],
  language: string | null,
): Promise<SentMatter[]> {
  const [mails, timeZone] = await Promise.all([
    prisma.sentMessage.findMany({
      where: {
        userId,
        gmailId: { in: matters.map(({ lastEmailId }) => lastEmailId.slice(sentId("").length)) },
      },
      select: { gmailId: true, to: true, subject: true, sentAt: true, inbox: true },
    }),
    getUserTimeZone(userId),
  ]);
  const byId = new Map(mails.map((mail) => [sentId(mail.gmailId), mail]));
  return matters.flatMap((matter) => {
    const mail = byId.get(matter.lastEmailId);
    return mail ? [wire(mail, matter, timeZone, language)] : [];
  });
}

/** One of them, by the id its row has on a list. */
export async function sentMatterOf(
  userId: string,
  id: string,
  language: string | null,
): Promise<SentMatter | null> {
  const matters = await prisma.mailMatter.findMany({ where: { userId, lastEmailId: id }, take: 1 });
  return (await withMails(userId, matters, language))[0] ?? null;
}

/**
 * The user's own mails Home shows as waiting: those whose conversation stands under Waiting
 * in Mail, so that no person is in one and not in the other. Mail written first that got no
 * answer in time is the user's own matter again (`late`).
 */
export async function sentWaiting(
  userId: string,
  now = new Date(),
): Promise<Array<WaitingOnItem & { late?: true }>> {
  const items = await waitingOnThreads(userId, { minDays: 0, now });
  if (items.length === 0) return [];
  const keyOf = (item: WaitingOnItem) =>
    threadKeyOf({
      id: "",
      threadId: item.threadId,
      linkedInboxAccountId: item.inbox === "primary" ? null : item.inbox,
    });
  const threads = await prisma.mailMatterThread.findMany({
    where: { userId, threadKey: { in: items.map(keyOf) } },
    select: { threadKey: true, matter: true },
  });
  const matterOf = new Map(threads.map(({ threadKey, matter }) => [threadKey, matter]));
  return items.flatMap((item) => {
    const matter = matterOf.get(keyOf(item));
    if (!matter) return [];
    const { state } = infoOf(matter, 1, now, "UTC", null);
    const first = matter.lastEmailId.startsWith(sentId(""));
    if (first && state === "mine") return [{ ...item, late: true as const }];
    return state === "waiting" ? [item] : [];
  });
}
