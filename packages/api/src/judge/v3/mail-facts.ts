/**
 * The stored facts of listed mail (AttentionFacts), kept in memory: the same
 * mails are asked for on every refresh, and facts are written once per reading.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../../db.js";
import { CheckedRows, updatedAtVersion } from "../../kept-rows.js";

const SELECT = {
  sourceId: true,
  facts: true,
  v2Tier: true,
  extractedAt: true,
  updatedAt: true,
} satisfies Prisma.AttentionFactsSelect;

export type MailFacts = Prisma.AttentionFactsGetPayload<{ select: typeof SELECT }>;

/** By mail id. The JSON is shared between readers: never change it in place. */
export const mailFacts = new CheckedRows<MailFacts>({
  name: "mail-facts",
  table: Prisma.sql`"AttentionFacts"`,
  match: Prisma.sql`t."source" = 'EMAIL' AND t."sourceId" = k."key"`,
  load: (userId, sourceIds) =>
    prisma.attentionFacts.findMany({
      where: { userId, source: "EMAIL", sourceId: { in: sourceIds } },
      select: SELECT,
    }),
  keyOf: ({ sourceId }) => sourceId,
  versionOf: updatedAtVersion,
});
