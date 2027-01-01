/**
 * Travel: when the person's zone changes, what they set on their own clock moves
 * with them (due.ts reanchored). Their zone is AutomationConfig.timezone, which
 * the client keeps on the device's zone unless they fixed one in Settings. It moves
 * where that is saved (routes/automations.ts): nothing looks for it by the clock.
 */

import { checklistOpenTo } from "../../config.js";
import { prisma } from "../../db.js";
import { captureDbFailure } from "../../report-db-failure.js";
import { normalizeTimeZone } from "../../time-zone.js";
import { reanchored } from "./due.js";

interface Row {
  id: string;
  dueLocal: string | null;
  dueDate: Date | null;
  dueZone: string | null;
  remindAt: Date | null;
  remindLocal: string | null;
  timezone: string;
}

/** The user's items set in another zone than they are in now. Returns how many moved. */
export async function reanchorZone(userId: string): Promise<number> {
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT t."id", t."dueLocal", t."dueDate", t."dueZone", t."remindAt", t."remindLocal", c."timezone"
    FROM "Task" t JOIN "AutomationConfig" c ON c."userId" = t."userId"
    WHERE t."userId" = ${userId} AND t."status" <> 'DONE'
      AND (t."dueLocal" IS NOT NULL OR t."remindLocal" IS NOT NULL)
      AND t."dueZone" IS DISTINCT FROM c."timezone"`;
  let moved = 0;
  for (const { id, timezone, ...was } of rows) {
    const { count } = await prisma.task.updateMany({
      // Unchanged since it was read: an edit or a ring in between wins.
      where: {
        id,
        dueLocal: was.dueLocal,
        dueZone: was.dueZone,
        remindAt: was.remindAt,
        remindLocal: was.remindLocal,
      },
      data: { ...reanchored(was, normalizeTimeZone(timezone)), dueZone: timezone },
    });
    moved += count;
  }
  return moved;
}

/** After the person's zone was saved. Never throws: the setting itself has been made. */
export async function zoneChanged(userId: string): Promise<void> {
  if (!checklistOpenTo(userId)) return;
  try {
    await reanchorZone(userId);
  } catch (err) {
    captureDbFailure("[CHECKLIST] items did not follow the new zone", err, {
      tags: { scope: "checklist.zone" },
      extra: { userId },
    });
  }
}
