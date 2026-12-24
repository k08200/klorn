/**
 * One auto-tidy move: the mail goes to Trash through the clean-up action service
 * as its own ledger batch (source AUTOMATION), so it can be restored alone for 30
 * days. The ledger keeps why, who and the subject, because the row is gone.
 */

import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { displayNameOf, extractEmailAddress } from "./email-address.js";
import { executeMailAction } from "./mail-actions.js";

export const TIDY_SOURCE = "AUTOMATION" as const;
export type TidyReason = "promotion" | "code";
/** Moves per user in 24 hours, both rules together. */
export const DAILY_MOVE_CAP = 200;
export const DAY_MS = 86_400_000;
const NAME_MAX = 200;
const SUBJECT_MAX = 500;

export interface TidyTarget {
  id: string;
  gmailId: string;
  from: string;
  subject: string;
}

/** How many more mails may be moved for this user now. */
export async function roomLeft(userId: string, now: Date): Promise<number> {
  const moved = await prisma.mailActionBatch.count({
    where: { userId, source: TIDY_SOURCE, createdAt: { gte: new Date(now.getTime() - DAY_MS) } },
  });
  return Math.max(0, DAILY_MOVE_CAP - moved);
}

/** Without mail the ledger already acted on, or that a restore brought back: never twice. */
export async function notInLedger<T extends { gmailId: string }>(
  userId: string,
  mails: readonly T[],
): Promise<T[]> {
  if (mails.length === 0) return [];
  const ids = mails.map((mail) => mail.gmailId);
  const items = await prisma.mailActionItem.findMany({
    where: {
      userId,
      OR: [{ providerMessageId: { in: ids } }, { restoredMessageId: { in: ids } }],
    },
    select: { providerMessageId: true, restoredMessageId: true },
  });
  const seen = new Set(items.flatMap((item) => [item.providerMessageId, item.restoredMessageId]));
  return mails.filter((mail) => !seen.has(mail.gmailId));
}

/** True when the mail is in Trash. Never rejects; a failed move is not tried again. */
export async function moveToTrash(
  userId: string,
  mail: TidyTarget,
  reason: TidyReason,
): Promise<boolean> {
  try {
    const result = await executeMailAction({
      userId,
      action: "trash",
      source: TIDY_SOURCE,
      emailIds: [mail.id],
      explicit: false,
      // Starred or moved to spam since the sweep read it: left where it is.
      planGuard: { includeStarred: false },
      tidied: {
        reason,
        senderAddress: extractEmailAddress(mail.from),
        senderName: displayNameOf(mail.from)?.slice(0, NAME_MAX) ?? null,
        subject: mail.subject.slice(0, SUBJECT_MAX),
      },
    });
    return result.status === "DONE";
  } catch (err) {
    reportTidyFailure("move", err, { userId, emailId: mail.id });
    return false;
  }
}

export function reportTidyFailure(
  step: "move" | "sweep" | "codes",
  err: unknown,
  ids: { userId?: string; emailId?: string },
): void {
  logDbFailure("[AUTO-TIDY] failed", err, { ids: { step, ...ids } });
  captureDbFailure("[AUTO-TIDY] failed", err, {
    tags: { scope: `auto-tidy.${step}` },
    extra: ids,
  });
}
