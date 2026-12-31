/**
 * What a re-sync compares of a stored mail, by the provider's message id. Every
 * poll lists the same newest mails again, so the rows are asked for in one read
 * and those that did not change come from memory (kept-rows.ts).
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { CheckedRows, updatedAtVersion } from "../kept-rows.js";

/** The columns a re-sync compares, never the body or the HTML. */
export const RESYNC_SELECT = {
  id: true,
  isRead: true,
  isStarred: true,
  labels: true,
  fromAddress: true,
  snippet: true,
  listUnsubscribeMailto: true,
  listUnsubscribeUrl: true,
  listUnsubscribeOneClick: true,
  linkedInboxAccountId: true,
  messageIdHeader: true,
} satisfies Prisma.EmailMessageSelect;

export type StoredMail = Prisma.EmailMessageGetPayload<{ select: typeof RESYNC_SELECT }>;

const mails = new CheckedRows<StoredMail & { gmailId: string; updatedAt: Date }>({
  name: "stored-mail",
  table: Prisma.sql`"EmailMessage"`,
  match: Prisma.sql`t."gmailId" = k."key"`,
  load: (userId, gmailIds) =>
    prisma.emailMessage.findMany({
      where: { userId, gmailId: { in: gmailIds } },
      select: { ...RESYNC_SELECT, gmailId: true, updatedAt: true },
    }),
  keyOf: ({ gmailId }) => gmailId,
  versionOf: updatedAtVersion,
});

/** The user's stored mails among these provider ids; one without a row is left out. */
export const storedMails = (
  userId: string,
  gmailIds: readonly string[],
): Promise<ReadonlyMap<string, StoredMail>> => mails.read(userId, gmailIds);
