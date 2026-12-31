/**
 * What kept coupons (kept-coupons.ts) and higher bills (kept-bills.ts) have in common:
 * a kept row lives only as long as its mail may be believed and is wanted.
 *
 *   - Marked as suspected fraud after it was kept: the row is deleted.
 *   - The sender blocked since: not shown and not reminded of. The row stays, so that
 *     it is back when the block goes.
 *   - The mail deleted or marked as spam in Klorn: its row goes with it. Of one the user
 *     is done with, only what stops it from coming back stays: a coupon's one-way mark
 *     (coupon-mark.ts), a bill's mail id. Archiving deletes nothing, nor does what
 *     auto-tidy moves on its own.
 */

import { billCompareOpenTo, couponKeepOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { COUPON_MARK, markedRow } from "./coupon-mark.js";
import { matchingBlock } from "./sender-block-match.js";
import { fraudAmong } from "./suspected-fraud.js";

export interface KeptRow {
  id: string;
  emailId: string;
  address: string | null;
  linkedInboxAccountId: string | null;
}

/** Take away what was kept of these mails. */
export async function dropKept(
  userId: string,
  emailIds: readonly string[],
  which: { openOnly?: boolean } = {},
): Promise<void> {
  if (emailIds.length === 0) return;
  const where = {
    userId,
    emailId: { in: [...emailIds] },
    ...(which.openOnly ? { closedAt: null } : {}),
  };
  await Promise.all([
    prisma.keptCoupon.deleteMany({ where }),
    prisma.keptBill.deleteMany({ where }),
  ]);
}

/** What the user is done with, of deleted mails: nothing readable stays of it. */
async function emptyClosed(userId: string, emailIds: readonly string[]): Promise<void> {
  const where = { userId, emailId: { in: [...emailIds] }, closedAt: { not: null } };
  const coupons = await prisma.keptCoupon.findMany({
    where: { ...where, OR: [{ code: null }, { NOT: { code: { startsWith: COUPON_MARK } } }] },
  });
  for (const row of coupons) {
    await prisma.keptCoupon.updateMany({ where: { id: row.id }, data: markedRow(row) });
  }
  await prisma.keptBill.updateMany({
    where,
    data: {
      address: null,
      linkedInboxAccountId: null,
      sender: "",
      currency: "",
      amount: 0,
      previous: 0,
    },
  });
}

/**
 * The rows that may be shown now, in their order, each with whether Klorn still has its
 * mail. Three look-ups by key, and none for an empty list.
 */
export async function showable<Row extends KeptRow>(
  userId: string,
  rows: readonly Row[],
): Promise<(Row & { mailHere: boolean })[]> {
  if (rows.length === 0) return [];
  const emailIds = rows.map((row) => row.emailId);
  const [fraud, blocks, mails] = await Promise.all([
    fraudAmong(userId, emailIds),
    prisma.senderBlock.findMany({
      where: { userId },
      select: { scope: true, value: true, linkedInboxAccountId: true },
    }),
    prisma.emailMessage.findMany({
      where: { userId, id: { in: emailIds } },
      select: { id: true },
    }),
  ]);
  await dropKept(userId, [...fraud]);
  const here = new Set(mails.map((mail) => mail.id));
  return rows
    .filter((row) => !fraud.has(row.emailId))
    .filter((row) => !matchingBlock(blocks, row.address ?? "", row.linkedInboxAccountId))
    .map((row) => ({ ...row, mailHere: here.has(row.emailId) }));
}

/** Whether an action on mails takes what was kept of them: not archiving, nor auto-tidy. */
export const takesKept = (action: string, source: string): boolean =>
  (action === "trash" || action === "spam") && source !== "AUTOMATION";

/**
 * The user deleted these mails in Klorn, or marked them as spam; `batchId` is the action
 * that did, when it was one on several. No query while nothing is kept for the user.
 * Never rejects: the mails are gone whatever happens here.
 */
export async function dropKeptOfDeleted(
  userId: string,
  emailIds: readonly string[],
  batchId?: string,
): Promise<void> {
  if (emailIds.length === 0) return;
  if (!couponKeepOpenTo(userId) && !billCompareOpenTo(userId)) return;
  try {
    if (batchId) {
      const batch = await prisma.mailActionBatch.findUnique({
        where: { id: batchId },
        select: { action: true, source: true },
      });
      if (batch && !takesKept(batch.action, batch.source)) return;
    }
    await dropKept(userId, emailIds, { openOnly: true });
    await emptyClosed(userId, emailIds);
  } catch (err) {
    logDbFailure("[KEPT] not removed with its mail", err, { ids: { userId } });
    captureDbFailure("[KEPT] not removed with its mail", err, {
      tags: { scope: "kept.mail-deleted" },
      extra: { userId },
    });
  }
}
