/**
 * The state of a mail in SQL: the one of its matter. Every list and every count reads this
 * file, so that a number on one screen is the number on all of them. `e` is EmailMessage.
 */

import type { ShownMailState } from "@klorn/contract";
import { Prisma } from "@prisma/client";

/**
 * A message's conversation, unique per account: the provider thread id is only unique inside
 * one mailbox, so the account is part of the key, and a message without a thread id is its
 * own conversation. threadKeyOf (matters.ts) builds the same.
 */
export const THREAD_KEY = Prisma.sql`(COALESCE(e."linkedInboxAccountId", '') || ':' || COALESCE(e."threadId", e."id"))`;

/** What one row of a list and one step of a count is: the matter, else the conversation. */
export const MATTER_KEY = Prisma.sql`COALESCE(mm."id", ${THREAD_KEY})`;

export const MATTER_JOIN = Prisma.sql`
    LEFT JOIN "MailMatterThread" mt ON mt."userId" = e."userId" AND mt."threadKey" = ${THREAD_KEY}
    LEFT JOIN "MailMatter" mm ON mm."id" = mt."matterId" AND mm."userId" = e."userId"`;

/** Mail Klorn has not read is shown apart only while it is news; older mail is in All mail. */
export const UNSORTED_DAYS = 30;

const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * What people see. A matter put off comes back by itself, and so does one that waited for an
 * answer longer than agreed: both follow from the clock and need no job.
 */
export const SHOWN_STATE = Prisma.sql`CASE
      WHEN mm."id" IS NULL OR mm."state" = 'new' THEN 'unsorted'
      WHEN mm."laterUntil" > ${NOW} THEN 'later'
      WHEN mm."state" = 'waiting' AND mm."comesBackAt" <= ${NOW} THEN 'mine'
      ELSE mm."state" END`;

export function stateSql(state: ShownMailState): Prisma.Sql {
  const recent =
    state === "unsorted"
      ? Prisma.sql`AND e."receivedAt" >= ${NOW} - make_interval(days => ${UNSORTED_DAYS}::int)`
      : Prisma.empty;
  return Prisma.sql`AND ${SHOWN_STATE} = ${state} ${recent}`;
}
