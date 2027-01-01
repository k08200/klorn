/** What is the owner's, for Home: the same matters in the same order as Mail's first list. */

import type { MailStateInfo } from "@klorn/contract";
import { prisma } from "../db.js";
import type { InboxScope } from "../judge/email-lanes.js";
import { KeptRows } from "../kept-rows.js";
import { startBackfill } from "./backfill.js";
import { pageMatters, readStates, stateInfoFor } from "./read.js";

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

interface HomeList {
  key: string;
  version: string;
  matters: HomeMatter[];
}

/** "No answer since Tuesday" becomes a date in time: an unchanged list is kept this long. */
const KEPT_MS = 3_600_000;

/** The list is asked for every minute and seldom changes: kept until the numbers say so. */
function keptList(userId: string, scope: InboxScope, language: string, stamp: string) {
  const key = `${scope.kind === "linked" ? scope.id : scope.kind} ${language}`;
  const version = `${stamp} ${Math.floor(Date.now() / KEPT_MS)}`;
  const lists = new KeptRows<HomeList>({
    name: "mail-state.home",
    load: async () => [{ key, version, matters: await readMine(userId, scope, language) }],
    keyOf: (list) => list.key,
    versionOf: (list) => list.version,
  });
  return lists.readAt(userId, [{ key, version }]).then((found) => found.get(key)?.matters ?? []);
}

async function readMine(
  userId: string,
  scope: InboxScope,
  language: string,
): Promise<HomeMatter[]> {
  const { ids } = await pageMatters({ userId, view: "mine", scope, skip: 0, take: HOME_TAKE });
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
  return ids.flatMap((id) => {
    const row = byId.get(id);
    const info = infos.get(id);
    return row && info ? [{ ...row, info }] : [];
  });
}

export async function homeMatters(
  userId: string,
  scope: InboxScope,
  language: string,
): Promise<{ matters: HomeMatter[]; count: number }> {
  startBackfill(userId);
  const { counts, version } = await readStates(userId, scope);
  return { matters: await keptList(userId, scope, language, version), count: counts.mine };
}
