/**
 * The checklist's items (CHECKLIST_ENABLED): one Task row each. Every read and
 * write is scoped by the signed-in user's id, so another user's id is not found.
 */

import type {
  ChecklistItem,
  ChecklistLater,
  ChecklistPatchRequest,
  ChecklistResponse,
  ChecklistState,
} from "@klorn/contract";
import type { Prisma, Task, TaskStatus } from "@prisma/client";
import { prisma } from "../../db.js";
import {
  deleteAttentionForTask,
  upsertAttentionForCommitment,
  upsertAttentionForTask,
} from "../../judge/attention-mirror.js";
import {
  getUserNotificationLanguage,
  notificationCopy,
} from "../../notify/notification-strings.js";
import { isWithinQuietHours, type QuietHoursConfig } from "../../notify/quiet-hours.js";
import { localDateKey, normalizeTimeZone } from "../../time-zone.js";
import {
  loadPromiseSendIds,
  maybeRefreshCompletionSuggestions,
  USER_SEND_ORIGINS,
} from "../commitment-completion.js";
import { writeCommitmentReceipt } from "../commitment-receipts.js";
import { updateCommitment } from "../commitments.js";
import { type AreaOfAccount, areasOf } from "./area.js";
import { dueColumns, dueOf, laterColumns } from "./due.js";
import { itemPath } from "./path.js";
import { checklistSuggestions, syncPromiseItems } from "./promises.js";
import { reanchorZone } from "./zone.js";

/** Open items a user can have; the next is refused. Also bounds every read. */
export const MAX_OPEN_ITEMS = 1000;
/** Finished items listed. */
const DONE_LISTED = 100;
const SENDS_READ = 1000;
const PRIMARY_INBOX = "primary";

const STATUS: Record<ChecklistState, TaskStatus> = {
  todo: "TODO",
  doing: "IN_PROGRESS",
  done: "DONE",
};
const STATE: Record<TaskStatus, ChecklistState> = {
  TODO: "todo",
  IN_PROGRESS: "doing",
  DONE: "done",
};

const WITH_PROMISE = {
  commitment: {
    select: {
      counterpartyName: true,
      counterpartyEmail: true,
      completionSuggestedAt: true,
      status: true,
    },
  },
} satisfies Prisma.TaskInclude;
type Row = Prisma.TaskGetPayload<{ include: typeof WITH_PROMISE }>;

interface Reader {
  userId: string;
  zone: string;
  today: string;
  now: Date;
  quiet: QuietHoursConfig;
  areaOf: AreaOfAccount;
}

async function readerOf(userId: string, now: Date): Promise<Reader> {
  const [config, areaOf] = await Promise.all([
    prisma.automationConfig.findUnique({
      where: { userId },
      select: { timezone: true, quietHoursStart: true, quietHoursEnd: true },
    }),
    areasOf(userId),
  ]);
  const zone = normalizeTimeZone(config?.timezone);
  return {
    userId,
    zone,
    today: localDateKey(now, zone),
    now,
    quiet: {
      quietHoursStart: config?.quietHoursStart ?? null,
      quietHoursEnd: config?.quietHoursEnd ?? null,
    },
    areaOf,
  };
}

/**
 * The open items a later sent mail suggests are finished: the user wrote in the
 * item's own thread, from its own mailbox, after it was put on the list (after
 * "Not yet", when they said that), and what they wrote is not itself a promise.
 * Only whether a mail was sent is read, never its words, so no language is
 * favoured. A question for the user: nothing here ticks anything off.
 */
async function askedDone(userId: string, rows: readonly Row[]): Promise<Set<string>> {
  const asked = new Set<string>();
  const byThread: Row[] = [];
  for (const row of rows) {
    if (row.status === "DONE") continue;
    const suggested = row.commitment?.completionSuggestedAt;
    if (suggested && (!row.notYetAt || suggested > row.notYetAt)) asked.add(row.id);
    else if (row.sourceThreadId && (!row.commitment || row.notYetAt)) byThread.push(row);
  }
  if (byThread.length === 0) return asked;
  const threadIds = [...new Set(byThread.map((r) => r.sourceThreadId as string))];
  const [sends, promised] = await Promise.all([
    prisma.sentMessage.findMany({
      where: {
        userId,
        threadId: { in: threadIds },
        OR: [{ origin: null }, { origin: { in: USER_SEND_ORIGINS } }],
      },
      select: { threadId: true, inbox: true, sentAt: true, gmailId: true },
      orderBy: { sentAt: "desc" },
      take: SENDS_READ,
    }),
    loadPromiseSendIds(
      userId,
      threadIds.map((threadId) => ({ owner: "USER" as const, threadId })),
    ),
  ]);
  for (const row of byThread) {
    const after = row.notYetAt ?? row.createdAt;
    const sent = sends.some(
      (s) =>
        s.threadId === row.sourceThreadId &&
        s.inbox === (row.sourceAccountId ?? PRIMARY_INBOX) &&
        s.sentAt > after &&
        !promised.has(s.gmailId),
    );
    if (sent) asked.add(row.id);
  }
  return asked;
}

async function toItems(rows: readonly Row[], reader: Reader): Promise<ChecklistItem[]> {
  const { userId, zone, today, now, quiet } = reader;
  const mailIds = [...new Set(rows.flatMap((r) => r.sourceEmailId ?? []))];
  const [asked, mails] = await Promise.all([
    askedDone(userId, rows),
    mailIds.length === 0
      ? []
      : prisma.emailMessage.findMany({
          where: { userId, id: { in: mailIds } },
          select: { id: true, subject: true, from: true },
        }),
  ]);
  const mailOf = new Map(mails.map((m) => [m.id, m]));
  return rows.map((row) => {
    const due = dueOf(row, zone);
    const done = row.status === "DONE";
    const late = due?.time ? (row.dueDate as Date) <= now : due !== null && due.date < today;
    const remindAt = !done && row.remindAt && row.remindAt > now ? row.remindAt : null;
    // Rows ticked off before doneAt existed say it by their last change.
    const doneAt = done ? (row.doneAt ?? row.updatedAt) : null;
    const mail = row.sourceEmailId ? mailOf.get(row.sourceEmailId) : undefined;
    return {
      id: row.id,
      title: row.title,
      state: STATE[row.status],
      area: (row.area ?? reader.areaOf(row.sourceAccountId)) === "WORK" ? "work" : "personal",
      due,
      overdue: !done && late,
      dueToday: due?.date === today,
      remindAt: remindAt?.toISOString() ?? null,
      quietUntil:
        remindAt && isWithinQuietHours(remindAt, quiet, zone) ? quiet.quietHoursEnd : null,
      doneAt: doneAt?.toISOString() ?? null,
      doneToday: doneAt !== null && localDateKey(doneAt, zone) === today,
      mail: mail ? { id: mail.id, subject: mail.subject, from: mail.from } : null,
      promise: row.commitment
        ? { to: row.commitment.counterpartyName ?? row.commitment.counterpartyEmail }
        : null,
      askDone: asked.has(row.id),
    };
  });
}

export async function listChecklist(userId: string, now = new Date()): Promise<ChecklistResponse> {
  await syncPromiseItems(userId, now);
  await reanchorZone({ userId });
  await maybeRefreshCompletionSuggestions(userId, now.getTime());
  const reader = await readerOf(userId, now);
  const [open, done, suggestions] = await Promise.all([
    prisma.task.findMany({
      where: { userId, status: { not: "DONE" } },
      include: WITH_PROMISE,
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
      take: MAX_OPEN_ITEMS,
    }),
    prisma.task.findMany({
      where: { userId, status: "DONE" },
      include: WITH_PROMISE,
      orderBy: [{ doneAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
      take: DONE_LISTED,
    }),
    checklistSuggestions(userId, reader.zone, now),
  ]);
  return {
    items: await toItems([...open, ...done], reader),
    suggestions,
    timeZone: reader.zone,
    today: reader.today,
  };
}

async function readItem(userId: string, id: string, now: Date): Promise<ChecklistItem | null> {
  const row = await prisma.task.findFirst({ where: { id, userId }, include: WITH_PROMISE });
  if (!row) return null;
  const [item] = await toItems([row], await readerOf(userId, now));
  return item;
}

async function full(userId: string): Promise<boolean> {
  return (
    (await prisma.task.count({ where: { userId, status: { not: "DONE" } } })) >= MAX_OPEN_ITEMS
  );
}

/** Null when the list is full. */
export async function addItem(
  userId: string,
  input: { title: string; due?: ChecklistItem["due"]; area?: ChecklistItem["area"] },
  now = new Date(),
): Promise<ChecklistItem | null> {
  if (await full(userId)) return null;
  const { zone, areaOf } = await readerOf(userId, now);
  const task = await prisma.task.create({
    data: {
      userId,
      title: input.title,
      area: input.area ? (input.area === "work" ? "WORK" : "PERSONAL") : areaOf(null),
      ...dueColumns(input.due ?? null, zone, now),
    },
  });
  await upsertAttentionForTask(task);
  return readItem(userId, task.id, now);
}

export type FromMail =
  | { ok: true; item: ChecklistItem; created: boolean }
  | { ok: false; reason: "no_mail" | "full" };

/**
 * "Add to checklist" on a mail. The mail is on the list once: a second tap finds
 * the open item, and a promise Klorn read in that mail is confirmed rather than
 * put beside itself.
 */
export async function addFromMail(
  userId: string,
  input: { emailId: string; title?: string; due?: ChecklistItem["due"] },
  now = new Date(),
): Promise<FromMail> {
  const mail = await prisma.emailMessage.findFirst({
    where: { id: input.emailId, userId },
    select: { id: true, subject: true, threadId: true, linkedInboxAccountId: true },
  });
  if (!mail) return { ok: false, reason: "no_mail" };
  if (await full(userId)) return { ok: false, reason: "full" };
  const reader = await readerOf(userId, now);

  const promise = await prisma.commitment.findFirst({
    where: { userId, owner: "USER", status: "OPEN", sourceType: "EMAIL", sourceId: mail.id },
    orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
    select: { id: true, confirmedAt: true, task: { select: { id: true } } },
  });
  if (promise && !promise.task) {
    await updateCommitment(promise.id, userId, { confirmedAt: promise.confirmedAt ?? now });
  }

  const title = input.title ?? (mail.subject.trim() || (await noSubject(userId)));
  const { id, created } = await prisma.$transaction(async (tx) => {
    // Two taps, or two tabs, take turns.
    const lock = `checklist-mail:${userId}:${mail.id}`;
    await tx.$executeRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${lock}))`;
    const there = await tx.task.findFirst({
      where: { userId, sourceEmailId: mail.id, status: { not: "DONE" } },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (there) return { id: there.id, created: false };
    const task = await tx.task.create({
      data: {
        userId,
        title,
        area: reader.areaOf(mail.linkedInboxAccountId),
        sourceEmailId: mail.id,
        sourceThreadId: mail.threadId,
        sourceAccountId: mail.linkedInboxAccountId,
        ...dueColumns(input.due ?? null, reader.zone, now),
      },
      select: { id: true },
    });
    return { id: task.id, created: true };
  });
  const item = await readItem(userId, id, now);
  if (!item) return { ok: false, reason: "no_mail" };
  return { ok: true, item, created: created || (promise !== null && !promise.task) };
}

async function noSubject(userId: string): Promise<string> {
  return notificationCopy(await getUserNotificationLanguage(userId)).noSubject;
}

/** The bell stops asking about an item that is settled. */
async function quietBell(userId: string, id: string): Promise<void> {
  await prisma.notification.updateMany({
    where: { userId, link: itemPath(id), isRead: false },
    data: { isRead: true },
  });
}

/**
 * Settle a promise and its item together, or put both back. The receipt is
 * written first, as for "Already handled" (routes/due-soon.ts).
 */
async function settlePromise(row: Task, done: boolean, now: Date): Promise<void> {
  const commitmentId = row.commitmentId as string;
  const was = await prisma.commitment.findFirst({
    where: { id: commitmentId, userId: row.userId },
    select: { status: true, completedAt: true },
  });
  if (!was || (was.status === "DONE") === done) return;
  await writeCommitmentReceipt({
    userId: row.userId,
    action: done ? "commitment_mark_handled" : "commitment_undo_handled",
    target: commitmentId,
    input: { commitmentId, status: was.status, taskId: row.id },
    payload: { commitmentId, status: done ? "DONE" : "OPEN" },
    commitmentIds: [commitmentId],
    linkedInboxAccountId: row.sourceAccountId,
    snapshot: { status: was.status, completedAt: was.completedAt?.toISOString() ?? null },
    outcome: "done",
    approvedAt: now,
    approvedBy: row.userId,
  });
}

async function setState(row: Task, state: ChecklistState, now: Date): Promise<void> {
  const { id, userId, commitmentId } = row;
  const done = state === "done";
  if (commitmentId) await settlePromise(row, done, now);
  await prisma.$transaction([
    prisma.task.updateMany({
      where: { id, userId },
      data: {
        status: STATUS[state],
        doneAt: done ? (row.doneAt ?? now) : null,
        // Put back after its time: it is overdue, and does not ring for the past.
        ...(!done && row.remindAt && row.remindAt <= now
          ? { remindAt: null, remindLocal: null }
          : {}),
      },
    }),
    ...(commitmentId
      ? [
          prisma.commitment.updateMany({
            where: { id: commitmentId, userId },
            data: done
              ? { status: "DONE", completedAt: now }
              : { status: "OPEN", completedAt: null },
          }),
        ]
      : []),
  ]);
  if (done) await quietBell(userId, id);
  if (commitmentId) {
    const promise = await prisma.commitment.findFirst({ where: { id: commitmentId, userId } });
    if (promise) await upsertAttentionForCommitment(promise);
  }
}

export async function changeItem(
  userId: string,
  id: string,
  patch: ChecklistPatchRequest,
  now = new Date(),
): Promise<ChecklistItem | null> {
  const row = await prisma.task.findFirst({ where: { id, userId } });
  if (!row) return null;
  const { zone } = await readerOf(userId, now);
  const was = dueOf(row, zone);
  const moved =
    patch.due !== undefined &&
    (patch.due?.date !== was?.date || (patch.due?.time ?? null) !== (was?.time ?? null));
  const data: Prisma.TaskUpdateManyMutationInput = {
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.area ? { area: patch.area === "work" ? "WORK" : "PERSONAL" } : {}),
    ...(patch.notYet ? { notYetAt: now } : {}),
    ...(moved ? dueColumns(patch.due ?? null, zone, now) : {}),
  };
  if (Object.keys(data).length > 0) await prisma.task.updateMany({ where: { id, userId }, data });
  if (row.commitmentId && (moved || patch.title !== undefined)) {
    // The promise reads the same in Approvals and in "Due soon". Written directly:
    // updateCommitment would hand the new time back to this item as a fixed instant.
    await prisma.commitment.updateMany({
      where: { id: row.commitmentId, userId },
      data: {
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(moved
          ? { dueAt: dueColumns(patch.due ?? null, zone, now).dueDate, dueText: null }
          : {}),
      },
    });
  }
  if (moved) await quietBell(userId, id);
  if (patch.state) {
    const current = await prisma.task.findFirst({ where: { id, userId } });
    if (current) await setState(current, patch.state, now);
  }
  const after = await prisma.task.findFirst({ where: { id, userId } });
  if (!after) return null;
  await upsertAttentionForTask(after);
  return readItem(userId, id, now);
}

/** Null when it is gone or finished: there is nothing to be reminded of. */
export async function remindLater(
  userId: string,
  id: string,
  when: ChecklistLater,
  now = new Date(),
  /** From a notification: only while the ring it came from is still the last word. */
  onlyAfterRing = false,
): Promise<ChecklistItem | null> {
  const row = await prisma.task.findFirst({ where: { id, userId, status: { not: "DONE" } } });
  if (!row) return null;
  const { zone } = await readerOf(userId, now);
  await prisma.task.updateMany({
    where: {
      id,
      userId,
      status: { not: "DONE" },
      ...(onlyAfterRing ? { remindAt: null } : {}),
    },
    data: laterColumns(when, row, zone, now),
  });
  await quietBell(userId, id);
  return readItem(userId, id, now);
}

/**
 * Deleting the item of a promise says it is none (DISMISSED): otherwise the
 * promise would put it back.
 */
export async function deleteItem(userId: string, id: string): Promise<boolean> {
  const row = await prisma.task.findFirst({
    where: { id, userId },
    select: { commitmentId: true },
  });
  if (!row) return false;
  if (row.commitmentId) await updateCommitment(row.commitmentId, userId, { status: "DISMISSED" });
  await prisma.task.deleteMany({ where: { id, userId } });
  await deleteAttentionForTask(id, userId);
  await quietBell(userId, id);
  return true;
}
