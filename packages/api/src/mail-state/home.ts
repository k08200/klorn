/** What is the owner's, for Home: the same matters in the same order as Mail's first list. */

import type { MailStateInfo } from "@klorn/contract";
import { prisma } from "../db.js";
import type { InboxScope } from "../judge/email-lanes.js";
import { startBackfill } from "./backfill.js";
import { countMatters, pageMatters, stateInfoFor } from "./read.js";

/** Faces and rows; the number beside them counts every matter. */
const HOME_TAKE = 50;

export interface HomeMatter {
  id: string;
  from: string;
  subject: string;
  receivedAt: Date;
  threadId: string | null;
  linkedInboxAccountId: string | null;
  info: MailStateInfo;
}

export async function homeMatters(
  userId: string,
  scope: InboxScope,
  language: string,
): Promise<{ matters: HomeMatter[]; count: number }> {
  startBackfill(userId);
  const [{ ids }, counts] = await Promise.all([
    pageMatters({ userId, view: "mine", scope, skip: 0, take: HOME_TAKE }),
    countMatters(userId, scope),
  ]);
  const rows = await prisma.emailMessage.findMany({
    where: { userId, id: { in: ids } },
    select: {
      id: true,
      from: true,
      subject: true,
      receivedAt: true,
      threadId: true,
      linkedInboxAccountId: true,
    },
  });
  const infos = await stateInfoFor(userId, rows, language);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const matters = ids.flatMap((id) => {
    const row = byId.get(id);
    const info = infos.get(id);
    return row && info ? [{ ...row, info }] : [];
  });
  return { matters, count: counts.mine };
}
