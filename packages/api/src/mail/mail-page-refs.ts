/**
 * Which mails a page of the plain mail list holds, and when each was last written.
 * An open list asks for it every minute, so the ids are read again only when the
 * page is another (kept-answers.ts).
 */

import { Prisma } from "@prisma/client";
import { keptAnswer, questionKey } from "../kept-answers.js";

interface MailPage {
  unread: boolean;
  /** "primary", a linked account's id, or undefined for every inbox. */
  inbox: string | undefined;
  /** Mails of the same second in the order of their ids. */
  byId: boolean;
  skip: number;
  take: number;
}

interface MailPageRef {
  id: string;
  updatedAt: Date;
}

/** `read` gives the page itself: the same mails in the same order as `page` says. */
export async function keptMailRefs(
  userId: string,
  page: MailPage,
  read: () => Promise<MailPageRef[]>,
): Promise<MailPageRef[]> {
  const inbox =
    page.inbox === undefined
      ? Prisma.empty
      : page.inbox === "primary"
        ? Prisma.sql`AND "linkedInboxAccountId" IS NULL`
        : Prisma.sql`AND "linkedInboxAccountId" = ${page.inbox}`;
  const order = page.byId ? Prisma.sql`, "id" DESC` : Prisma.empty;
  const { refs } = await keptAnswer<{ refs: MailPageRef[] }>({
    userId,
    name: `mail-page:${questionKey(page)}`,
    versions: [
      Prisma.sql`SELECT string_agg(concat_ws(' ', p."id", p."updatedAt", p."receivedAt"), ',' ORDER BY p."n")
        FROM (
          SELECT "id", "updatedAt", "receivedAt", row_number() OVER () AS "n" FROM (
            SELECT "id", "updatedAt", "receivedAt" FROM "EmailMessage"
            WHERE "userId" = ${userId} ${page.unread ? Prisma.sql`AND NOT "isRead"` : Prisma.empty} ${inbox}
            ORDER BY "receivedAt" DESC${order}
            OFFSET ${page.skip} LIMIT ${page.take}
          ) rows
        ) p`,
    ],
    load: async () => ({ whole: true, answer: { refs: await read() } }),
  });
  return refs;
}
