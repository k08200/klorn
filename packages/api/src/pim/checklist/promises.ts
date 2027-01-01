/**
 * Promises and the checklist: a promise the user confirmed (Commitment, owner
 * USER) has exactly one item (Task.commitmentId is unique), and the Commitment is
 * the master of whether it is settled. Ticking the item settles both in one
 * transaction (items.ts); a promise settled anywhere else (Approvals, "Already
 * handled") settles its item here.
 *
 * What Klorn only read in a mail stays a suggestion until the user confirms it,
 * whatever the reader's own confidence: confidence is Klorn's word, not theirs.
 */

import type { ChecklistSuggestion } from "@klorn/contract";
import type { Prisma } from "@prisma/client";
import { checklistOpenTo } from "../../config.js";
import { prisma } from "../../db.js";
import { captureDbFailure } from "../../report-db-failure.js";
import { getUserTimeZone } from "../../user-timezone.js";
import { type DueSoonRow, neverOwed, statesItsHour } from "../due-soon.js";
import { areasOf } from "./area.js";
import { withinWeeklyTaste } from "./auto-read-limit.js";
import { dueOf, promiseDueColumns } from "./due.js";

const SYNC_LIMIT = 200;
const DAY_MS = 86_400_000;
/** A suggestion nobody took is not news for ever. */
const SUGGESTED_WITHIN_DAYS = 14;
const OVERDUE_SUGGESTION_DAYS = 3;
const SUGGESTION_LIMIT = 20;

/** Confirmed by the user, or written into Klorn by them. */
const CONFIRMED: Prisma.CommitmentWhereInput = {
  OR: [{ confirmedAt: { not: null } }, { dedupKey: null, madeBy: "USER" }],
};

type MailRow = { id: string; subject: string | null; linkedInboxAccountId: string | null };

async function mailsOf(
  userId: string,
  rows: readonly { sourceType: string; sourceId: string | null }[],
): Promise<Map<string, MailRow>> {
  const ids = rows.flatMap((r) => (r.sourceType === "EMAIL" && r.sourceId ? [r.sourceId] : []));
  if (ids.length === 0) return new Map();
  const mails = await prisma.emailMessage.findMany({
    where: { userId, id: { in: [...new Set(ids)] } },
    select: { id: true, subject: true, linkedInboxAccountId: true },
  });
  return new Map(mails.map((m) => [m.id, m]));
}

/** An item for every confirmed promise that has none. A second server adds none twice. */
async function addMissing(userId: string, now: Date): Promise<void> {
  const rows = await prisma.commitment.findMany({
    where: { userId, owner: "USER", status: "OPEN", task: { is: null }, ...CONFIRMED },
    orderBy: { createdAt: "desc" },
    take: SYNC_LIMIT,
  });
  if (rows.length === 0) return;
  const [zone, areaOf, mails] = await Promise.all([
    getUserTimeZone(userId),
    areasOf(userId),
    mailsOf(userId, rows),
  ]);
  await prisma.task.createMany({
    data: rows.map((c) => {
      const mail = c.sourceId ? mails.get(c.sourceId) : undefined;
      return {
        userId,
        title: c.title,
        commitmentId: c.id,
        area: areaOf(mail?.linkedInboxAccountId ?? null),
        sourceEmailId: c.sourceType === "EMAIL" ? c.sourceId : null,
        sourceThreadId: c.sourceType === "EMAIL" ? c.threadId : null,
        sourceAccountId: mail?.linkedInboxAccountId ?? null,
        ...promiseDueColumns(c.dueAt, statesItsHour(c, zone), zone, now),
      };
    }),
    skipDuplicates: true,
  });
}

const FOLLOW: Prisma.TaskWhereInput = {
  OR: [
    { status: { not: "DONE" }, commitment: { is: { status: "DONE" } } },
    { status: "DONE", commitment: { is: { status: "OPEN" } } },
    { commitment: { is: { status: "DISMISSED" } } },
  ],
};

/** Items whose promise was settled, reopened or dismissed somewhere else follow it. */
export async function followPromises(userId: string, now: Date): Promise<void> {
  // One small read when all is well, as it nearly always is.
  const behind = await prisma.task.findFirst({
    where: { userId, ...FOLLOW },
    select: { id: true },
  });
  if (!behind) return;
  await prisma.task.updateMany({
    where: { userId, status: { not: "DONE" }, commitment: { is: { status: "DONE" } } },
    data: { status: "DONE", doneAt: now },
  });
  await prisma.task.updateMany({
    where: { userId, status: "DONE", commitment: { is: { status: "OPEN" } } },
    data: { status: "TODO", doneAt: null },
  });
  // Not a promise after all.
  await prisma.task.deleteMany({
    where: { userId, commitment: { is: { status: "DISMISSED" } } },
  });
}

export async function syncPromiseItems(userId: string, now = new Date()): Promise<void> {
  await followPromises(userId, now);
  await addMissing(userId, now);
}

/** After any change to a promise. Never throws: the change itself has been made. */
export async function promiseChanged(
  userId: string,
  commitmentId: string,
  changed: { dueMoved?: boolean; title?: string } = {},
): Promise<void> {
  if (!checklistOpenTo(userId)) return;
  try {
    const now = new Date();
    await syncPromiseItems(userId, now);
    if (!changed.dueMoved && changed.title === undefined) return;
    const row = await prisma.commitment.findFirst({ where: { id: commitmentId, userId } });
    if (!row) return;
    const zone = await getUserTimeZone(userId);
    await prisma.task.updateMany({
      where: { userId, commitmentId },
      data: {
        ...(changed.title === undefined ? {} : { title: changed.title }),
        ...(changed.dueMoved ? promiseDueColumns(row.dueAt, true, zone, now) : {}),
      },
    });
  } catch (err) {
    captureDbFailure("[CHECKLIST] promise sync failed", err, {
      tags: { scope: "checklist.promise" },
      extra: { userId, commitmentId },
    });
  }
}

/** Before a promise is deleted by its user: its item goes with it. */
export async function promiseDeleted(userId: string, commitmentId: string): Promise<void> {
  if (!checklistOpenTo(userId)) return;
  await prisma.task.deleteMany({ where: { userId, commitmentId } });
}

/** What Klorn read as owed by the user and they have not confirmed, newest first. */
export async function checklistSuggestions(
  userId: string,
  zone: string,
  now: Date,
): Promise<ChecklistSuggestion[]> {
  const rows = await prisma.commitment.findMany({
    where: {
      userId,
      owner: "USER",
      status: "OPEN",
      NOT: CONFIRMED,
      completionSuggestedAt: null,
      createdAt: { gte: new Date(now.getTime() - SUGGESTED_WITHIN_DAYS * DAY_MS) },
      AND: {
        OR: [
          { dueAt: null },
          { dueAt: { gte: new Date(now.getTime() - OVERDUE_SUGGESTION_DAYS * DAY_MS) } },
        ],
      },
    },
    orderBy: { createdAt: "desc" },
    take: SUGGESTION_LIMIT,
  });
  const mails = await mailsOf(userId, rows);
  const mine = rows.filter((c) => {
    const mail = c.sourceId ? (mails.get(c.sourceId) ?? null) : null;
    return !neverOwed({ ...c, mail, mailItemStatus: null } satisfies DueSoonRow);
  });
  return (await withinWeeklyTaste(userId, mine)).map((c) => ({
    id: c.id,
    title: c.title,
    due: dueOf(promiseDueColumns(c.dueAt, statesItsHour(c, zone), zone, now), zone),
    evidence: c.evidenceText,
    from: c.counterpartyName ?? c.counterpartyEmail,
    mailId: c.sourceId && mails.has(c.sourceId) ? c.sourceId : null,
  }));
}
