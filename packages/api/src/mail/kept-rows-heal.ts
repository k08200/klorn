/**
 * Kept coupons and bills that outlived their mail or a data wipe.
 *
 * A release from before these tables neither drops them with a deleted mail
 * (kept-rows.ts dropKeptOfDeleted) nor purges them with the account's data
 * (purge-user-data.ts). After a way back to it, this does both later. In normal
 * running it finds only what a failed clean-up left.
 *
 * What counts as proof:
 *   - The wipe: the row is older than the account's last finished one (DataWipe). A
 *     pending one is left to privacy/data-wipe-sweep.ts, which purges everything.
 *   - The deletion: the mail is gone and the action ledger has it as deleted or
 *     reported by the user, not by auto-tidy. The ledger goes back 30 days.
 *   - The single delete (DELETE /api/email/:id) writes no ledger. All it leaves is the
 *     time on the mail's DecisionLabel, and the single archive leaves the same. So an
 *     open row stays, since archiving must not take a coupon; one the user is done with
 *     is emptied, which nobody sees and which still stops it from coming back.
 * A missing mail alone proves nothing: auto-tidy moved it, or it left in Gmail itself.
 *
 * Runs with the daily clean-up in quote-request-read-retention.ts, behind no switch:
 * rows may be there from before one was closed. Pages by primary key and looks
 * everything up by key; running twice, or in two processes at once, does no harm.
 */

import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { dropWithMail, emptyClosed, takesKept } from "./kept-rows.js";
import { UNDO_ITEM_STATUSES } from "./mail-action-ledger.js";

const PAGE = 500;

interface Row {
  id: string;
  userId: string;
  emailId: string;
  sender: string;
  closedAt: Date | null;
  createdAt: Date;
}

interface KeptTable {
  page(after: string, take: number): Promise<Row[]>;
  remove(ids: string[]): Promise<unknown>;
}

const select = {
  id: true,
  userId: true,
  emailId: true,
  sender: true,
  closedAt: true,
  createdAt: true,
} as const;
const next = (after: string, take: number) =>
  ({ where: { id: { gt: after } }, orderBy: { id: "asc" }, take, select }) as const;

const TABLES: readonly KeptTable[] = [
  {
    page: (after, take) => prisma.keptCoupon.findMany(next(after, take)),
    remove: (ids) => prisma.keptCoupon.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    page: (after, take) => prisma.keptBill.findMany(next(after, take)),
    remove: (ids) => prisma.keptBill.deleteMany({ where: { id: { in: ids } } }),
  },
];

const keyOf = (row: { userId: string; emailId: string }) => `${row.userId}:${row.emailId}`;
const usersOf = (rows: readonly Row[]) => ({ in: [...new Set(rows.map((row) => row.userId))] });

/** Delete what is older than its account's last finished wipe; the rest is returned. */
async function dropWiped(table: KeptTable, rows: Row[]): Promise<Row[]> {
  const wipes = await prisma.dataWipe.findMany({
    where: { userId: usersOf(rows), purgedAt: { not: null } },
    select: { userId: true, purgedAt: true },
  });
  const purged = new Map(wipes.map(({ userId, purgedAt }) => [userId, purgedAt]));
  const isWiped = (row: Row) => row.createdAt < (purged.get(row.userId) ?? new Date(0));
  const wiped = rows.filter(isWiped);
  if (wiped.length > 0) await table.remove(wiped.map((row) => row.id));
  return rows.filter((row) => !isWiped(row));
}

async function perUser(
  rows: readonly Row[],
  run: (userId: string, emailIds: string[]) => Promise<void>,
): Promise<void> {
  const byUser = new Map<string, string[]>();
  for (const { userId, emailId } of rows) {
    byUser.set(userId, [...(byUser.get(userId) ?? []), emailId]);
  }
  for (const [userId, emailIds] of byUser) await run(userId, emailIds);
}

/** Finish the deletion of mails the user deleted or reported in Klorn. */
async function dropDeleted(rows: readonly Row[]): Promise<void> {
  if (rows.length === 0) return;
  const users = usersOf(rows);
  const emailIds = { in: rows.map((row) => row.emailId) };
  const items = await prisma.mailActionItem.findMany({
    where: { userId: users, emailId: emailIds },
    select: {
      userId: true,
      emailId: true,
      status: true,
      batch: { select: { action: true, source: true } },
    },
  });
  const stamps = await prisma.decisionLabel.findMany({
    where: { userId: users, source: "EMAIL", sourceId: emailIds, archivedAt: { not: null } },
    select: { userId: true, sourceId: true },
  });
  // Last: an undo marks its item before the mail is back.
  const mails = await prisma.emailMessage.findMany({
    where: { id: emailIds },
    select: { id: true },
  });
  const here = new Set(mails.map((mail) => mail.id));
  const inLedger = new Set(items.map(keyOf));
  const deleted = new Set(
    items
      .filter(({ status }) => UNDO_ITEM_STATUSES.includes(status))
      .filter(({ batch }) => takesKept(batch.action, batch.source))
      .map(keyOf),
  );
  const stamped = new Set(stamps.map((one) => keyOf({ ...one, emailId: one.sourceId })));
  const gone = rows.filter((row) => !here.has(row.emailId));
  await perUser(
    gone.filter((row) => deleted.has(keyOf(row))),
    dropWithMail,
  );
  await perUser(
    gone.filter((row) => row.closedAt && stamped.has(keyOf(row)) && !inLedger.has(keyOf(row))),
    emptyClosed,
  );
}

/** Never rejects. */
export async function healKeptRows(page = PAGE): Promise<void> {
  try {
    for (const table of TABLES) {
      for (let after = ""; ; ) {
        const rows = await table.page(after, page);
        if (rows.length === 0) break;
        const left = await dropWiped(table, rows);
        // Without a sender it is emptied already (kept-rows.ts).
        await dropDeleted(left.filter((row) => row.sender !== ""));
        if (rows.length < page) break;
        after = rows[rows.length - 1].id;
      }
    }
  } catch (err) {
    logDbFailure("[KEPT] rows without their mail not removed", err, { level: "error" });
    captureDbFailure("[KEPT] rows without their mail not removed", err, {
      tags: { scope: "kept.heal" },
    });
  }
}
