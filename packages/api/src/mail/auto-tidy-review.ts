/**
 * What the user sees and decides about auto-tidy: the senders it asks about, the
 * ones it deletes or keeps, what it moved, and the restore. A restored promotion
 * keeps its sender from then on; three restores in 24 hours turn auto-tidy off.
 */

import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { DAY_MS, TIDY_SOURCE } from "./auto-tidy-move.js";
import { stopTidying, type TidySettings, tidySettings } from "./auto-tidy-settings.js";
import { isClearTopic } from "./auto-tidy-topic.js";
import { type UndoResult, undoMailBatch } from "./mail-action-undo.js";

export type SenderChoice = "DELETE" | "KEEP";
export const RESTORES_THAT_STOP = 3;
const QUESTIONS_SHOWN = 5;
const SENDERS_SHOWN = 200;
const MOVED_SHOWN = 50;
const SAMPLE_SUBJECTS = 2;
const COUNT_DAYS = 30;

interface SenderView {
  id: string;
  address: string;
  name: string | null;
  topic: string;
}

export interface TidyQuestion extends SenderView {
  /** Its mail in the last 30 days, and a few subjects. */
  count: number;
  subjects: string[];
}

export interface TidyOverview {
  settings: TidySettings;
  /** When repeated restores turned it off, while it is still off. */
  stoppedAt: string | null;
  questions: TidyQuestion[];
  senders: Array<SenderView & { action: SenderChoice }>;
  moved: Array<{
    batchId: string;
    movedAt: string;
    reason: string | null;
    name: string | null;
    address: string | null;
    subject: string | null;
    restored: boolean;
  }>;
  /** Moved in the last 24 hours and not restored. */
  movedLastDay: number;
}

async function question(userId: string, sender: SenderView): Promise<TidyQuestion> {
  const where = {
    userId,
    from: { contains: escapeLikePattern(sender.address), mode: "insensitive" as const },
    receivedAt: { gte: new Date(Date.now() - COUNT_DAYS * DAY_MS) },
  };
  const [count, recent] = await Promise.all([
    prisma.emailMessage.count({ where }),
    prisma.emailMessage.findMany({
      where,
      select: { subject: true },
      orderBy: { receivedAt: "desc" },
      take: SAMPLE_SUBJECTS,
    }),
  ]);
  return { ...sender, count, subjects: recent.map((mail) => mail.subject) };
}

export async function tidyOverview(userId: string, now = new Date()): Promise<TidyOverview> {
  const movedDone = { userId, source: TIDY_SOURCE, status: { in: ["DONE", "PARTIAL"] } };
  const [state, rows, items, movedLastDay] = await Promise.all([
    tidySettings(userId),
    prisma.mailTidySender.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      take: SENDERS_SHOWN,
    }),
    prisma.mailActionItem.findMany({
      where: {
        userId,
        status: { in: ["DONE", "UNDONE", "UNDO_FAILED"] },
        batch: { source: TIDY_SOURCE },
      },
      orderBy: { createdAt: "desc" },
      take: MOVED_SHOWN,
    }),
    prisma.mailActionBatch.count({
      where: { ...movedDone, createdAt: { gte: new Date(now.getTime() - DAY_MS) } },
    }),
  ]);
  const view = (row: (typeof rows)[number]): SenderView => ({
    id: row.id,
    address: row.address,
    name: row.displayName,
    topic: row.topic,
  });
  const asks = (row: (typeof rows)[number]) =>
    row.choice === null && (row.readByUser || !isClearTopic(row.topic));
  // Off: nothing would be deleted, so there is nothing to ask.
  const open = state.promotions ? rows.filter(asks).slice(0, QUESTIONS_SHOWN) : [];
  return {
    settings: { promotions: state.promotions, codes: state.codes },
    stoppedAt: state.stoppedAt?.toISOString() ?? null,
    questions: await Promise.all(open.map((row) => question(userId, view(row)))),
    senders: rows
      .filter((row) => !asks(row))
      .map((row) => ({ ...view(row), action: row.choice === "KEEP" ? "KEEP" : "DELETE" })),
    moved: items.map((item) => ({
      batchId: item.batchId,
      movedAt: item.createdAt.toISOString(),
      reason: item.reason,
      name: item.senderName,
      address: item.senderAddress,
      subject: item.subject,
      restored: item.status === "UNDONE",
    })),
    movedLastDay,
  };
}

/** False when the sender is not the user's. */
export async function chooseSender(
  userId: string,
  id: string,
  choice: SenderChoice,
  now = new Date(),
): Promise<boolean> {
  const { count } = await prisma.mailTidySender.updateMany({
    where: { id, userId },
    data: { choice, choiceAt: now },
  });
  return count === 1;
}

async function keepSender(userId: string, address: string, name: string | null, now: Date) {
  const kept = { choice: "KEEP", choiceAt: now };
  await prisma.mailTidySender.upsert({
    where: { userId_address: { userId, address } },
    create: { userId, address, displayName: name, topic: "other", ...kept },
    update: kept,
  });
}

export type RestoreResult =
  | { kind: "not_found" }
  | { kind: "refused"; code: string }
  | { kind: "failed" }
  | { kind: "restored"; keptSender: boolean; stopped: boolean };

export async function restoreTidied(
  userId: string,
  batchId: string,
  now = new Date(),
): Promise<RestoreResult> {
  const item = await prisma.mailActionItem.findFirst({
    where: { userId, batchId, batch: { source: TIDY_SOURCE } },
    select: { reason: true, senderAddress: true, senderName: true },
  });
  if (!item) return { kind: "not_found" };
  const undone: UndoResult = await undoMailBatch(userId, batchId, { now });
  if (undone.kind === "not_found") return { kind: "not_found" };
  if (undone.kind === "refused") return { kind: "refused", code: undone.code };
  if (undone.kind === "running" || undone.restored === 0) return { kind: "failed" };
  const keptSender = item.reason === "promotion" && Boolean(item.senderAddress);
  if (keptSender && item.senderAddress) {
    await keepSender(userId, item.senderAddress, item.senderName, now);
  }
  const restores = await prisma.mailActionBatch.count({
    where: {
      userId,
      source: TIDY_SOURCE,
      undoneAt: { gte: new Date(now.getTime() - DAY_MS) },
    },
  });
  const settings = await tidySettings(userId);
  const stopped = restores >= RESTORES_THAT_STOP && (settings.promotions || settings.codes);
  if (stopped) await stopTidying(userId, now);
  return { kind: "restored", keptSender, stopped };
}
