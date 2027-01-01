/**
 * The daily "due soon" bundle (DUE_DIGEST, deadline plan decision 4): ONE
 * phone alert a day listing what the user owes that is due within 24 hours or
 * is overdue and still open ("마감 임박 3건: …"), never one push per item.
 * Only items due within 24 hours may ring at all (decision 1); this is their
 * ring, and it is ambient (push-bucket.ts): it never uses up the room live
 * interrupts need.
 *
 *   - When: in the user's local morning, never inside quiet hours, and later
 *     the same morning when quiet hours cover it (notify/morning-window.ts,
 *     the rule the other once-a-day reminders share), in
 *     AutomationConfig.timezone (Asia/Seoul by default).
 *   - Once per local day: the receipt (CommitmentActionReceipt, action
 *     due_digest_send) is written as a claim under "due-digest:<local date>"
 *     BEFORE the push; a second tick or a restart finds it and stops. A push
 *     the rate limit refused gives the key back, so a later tick retries.
 *   - Nothing due: no receipt, no bell row, no push.
 *   - What: the same selection Today's "Due soon" group shows
 *     (pim/due-soon.ts), minus rows a later reply or the sender's "got it"
 *     suggests were done.
 *   - Through the existing plumbing: a bell row (type "due_digest"), the live
 *     frame, and sendPushNotification under "task_due", so the user's
 *     "Task due" switch and quiet hours apply.
 *
 * No lane is involved: the bundle is a notification about ledger rows, and no
 * AttentionItem's tier changes.
 */

import type { DueSoonItem } from "@klorn/contract";
import { checklistOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { inMorningWindow } from "../notify/morning-window.js";
import {
  getUserNotificationLanguage,
  type NotificationLanguage,
} from "../notify/notification-strings.js";
import { sendPushNotification } from "../notify/push.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { localDateKey, normalizeTimeZone } from "../time-zone.js";
import { pushNotification } from "../websocket.js";
import { isReceiptConflict, KLORN_ACTOR, writeCommitmentReceipt } from "./commitment-receipts.js";
import { dueDigestOpenTo } from "./due-digest-flag.js";
import { loadDueSoon, refreshDueState } from "./due-soon.js";

export const DUE_DIGEST_TYPE = "due_digest";
export const DUE_DIGEST_KEY_PREFIX = "due-digest:";
/** Where the bundle opens: Today's "Due soon" group. */
export const DUE_DIGEST_URL = "/today#due-soon";
/** Titles named in the push before "+k". */
export const DUE_DIGEST_NAMED_MAX = 3;
const NAME_MAX = 40;
/** After a morning check found nothing, the next look waits this long. */
export const DUE_DIGEST_EMPTY_RECHECK_MS = 15 * 60_000;
const RATE_LIMITED = "rate_limited";

export type DueDigestOutcome =
  | "off"
  | "not_due"
  | "already_sent"
  | "empty"
  | "sent"
  | "held"
  | "failed";

interface DigestCopy {
  title: (count: number) => string;
  more: (count: number) => string;
  overdue: string;
  today: string;
  tomorrow: string;
}

const COPY: Record<NotificationLanguage, DigestCopy> = {
  en: {
    title: (n) => (n === 1 ? "1 item due soon" : `${n} items due soon`),
    more: (n) => `+${n} more`,
    overdue: "Overdue",
    today: "Today",
    tomorrow: "D-1",
  },
  ko: {
    title: (n) => `마감 임박 ${n}건`,
    more: (n) => `외 ${n}건`,
    overdue: "지남",
    today: "오늘",
    tomorrow: "D-1",
  },
  zh: {
    title: (n) => `${n} 项即将到期`,
    more: (n) => `等 ${n} 项`,
    overdue: "已逾期",
    today: "今天",
    tomorrow: "D-1",
  },
};

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The D-n chip in the bundle's text, by the item's bucket. */
export function digestChip(item: Pick<DueSoonItem, "dueBucket">, copy: DigestCopy): string {
  if (item.dueBucket === "overdue") return copy.overdue;
  if (item.dueBucket === "today") return copy.today;
  return copy.tomorrow;
}

/**
 * The bundle's text, pure: "마감 임박 3건" over "오늘 · 견적서 회신, D-1 · 계약서
 * 검토 외 1건". Null when there is nothing to send. `message` (the bell row)
 * lists every item, one per line.
 */
export function dueDigestContent(
  items: readonly DueSoonItem[],
  language: NotificationLanguage,
): { title: string; body: string; message: string } | null {
  if (items.length === 0) return null;
  const copy = COPY[language] ?? COPY.en;
  const line = (item: DueSoonItem) => `${digestChip(item, copy)} · ${clip(item.title, NAME_MAX)}`;
  const named = items.slice(0, DUE_DIGEST_NAMED_MAX).map(line).join(", ");
  const rest = items.length - DUE_DIGEST_NAMED_MAX;
  return {
    title: copy.title(items.length),
    body: rest > 0 ? `${named} ${copy.more(rest)}` : named,
    message: items.map(line).join("\n"),
  };
}

export function dueDigestKey(now: Date, timeZone: string): string {
  return `${DUE_DIGEST_KEY_PREFIX}${localDateKey(now, normalizeTimeZone(timeZone))}`;
}

/** The single account every item lives in, else null (the receipt names each in its input). */
function soleAccount(items: readonly DueSoonItem[]): string | null {
  const accounts = new Set(items.map((i) => i.linkedInboxAccountId ?? null));
  return accounts.size === 1 ? ([...accounts][0] ?? null) : null;
}

const emptyChecks = new Map<string, { key: string; at: number }>();
const EMPTY_TRACKED_USERS_MAX = 10_000;

/** Test seam: the empty-recheck memory is module state. */
export function resetDueDigestMemoryForTests(): void {
  emptyChecks.clear();
}

async function alreadySent(userId: string, dedupeKey: string): Promise<boolean> {
  const row = await prisma.commitmentActionReceipt.findUnique({
    where: { userId_dedupeKey: { userId, dedupeKey } },
    select: { id: true },
  });
  return row !== null;
}

/**
 * One user's bundle for today, if it is due now. Called from the scheduler's
 * per-user cycle; off for the user it returns before any query. Never throws.
 */
export async function maybeSendDueDigest(
  userId: string,
  timeZone: string,
  now: Date = new Date(),
): Promise<DueDigestOutcome> {
  if (!dueDigestOpenTo(userId)) return "off";
  // The checklist's morning line says it instead (checklist/morning.ts).
  if (checklistOpenTo(userId)) return "off";
  const tz = normalizeTimeZone(timeZone);
  const dedupeKey = dueDigestKey(now, tz);
  const empty = emptyChecks.get(userId);
  if (empty && empty.key === dedupeKey && now.getTime() - empty.at < DUE_DIGEST_EMPTY_RECHECK_MS) {
    return "not_due";
  }
  try {
    if (!(await inMorningWindow(userId, tz, now))) return "not_due";
    if (await alreadySent(userId, dedupeKey)) return "already_sent";
    await refreshDueState(userId, now);
    const { items } = await loadDueSoon(userId, now, { includeSuggested: false });
    const content = dueDigestContent(items, await getUserNotificationLanguage(userId));
    if (!content) {
      if (emptyChecks.size >= EMPTY_TRACKED_USERS_MAX) emptyChecks.clear();
      emptyChecks.set(userId, { key: dedupeKey, at: now.getTime() });
      return "empty";
    }
    return await sendBundle(userId, dedupeKey, items, content, now);
  } catch (err) {
    captureDbFailure("[DUE] due-soon bundle failed", err, {
      tags: { scope: "due_digest.send" },
      extra: { userId },
    });
    return "failed";
  }
}

async function sendBundle(
  userId: string,
  dedupeKey: string,
  items: readonly DueSoonItem[],
  content: { title: string; body: string; message: string },
  now: Date,
): Promise<DueDigestOutcome> {
  const payload = { title: content.title, body: content.body, url: DUE_DIGEST_URL };
  let receipt: { id: string };
  try {
    // No receipt, no push: the claim is written first.
    receipt = await writeCommitmentReceipt({
      userId,
      action: "due_digest_send",
      target: dedupeKey,
      input: items.map((i) => ({
        id: i.id,
        dueAt: i.dueAt,
        account: i.linkedInboxAccountId,
      })),
      payload,
      commitmentIds: items.map((i) => i.id),
      linkedInboxAccountId: soleAccount(items),
      dedupeKey,
      outcome: "claimed",
      approvedAt: now,
      approvedBy: KLORN_ACTOR,
    });
  } catch (err) {
    if (isReceiptConflict(err)) return "already_sent";
    throw err;
  }

  const bell = await prisma.notification.create({
    data: {
      userId,
      type: DUE_DIGEST_TYPE,
      title: content.title,
      message: content.message,
      link: DUE_DIGEST_URL,
    },
    select: { id: true, createdAt: true },
  });
  pushNotification(userId, {
    id: bell.id,
    type: DUE_DIGEST_TYPE,
    title: content.title,
    message: content.message,
    link: DUE_DIGEST_URL,
    createdAt: bell.createdAt.toISOString(),
    kind: "digest",
  });
  const result = await sendPushNotification(
    userId,
    { ...payload, bellNotificationId: bell.id, presentation: { kind: "digest" } },
    "task_due",
    { bucket: "ambient" },
  );
  const rateLimited = result.status !== "sent" && result.reason === RATE_LIMITED;
  await prisma.commitmentActionReceipt
    .update({
      where: { id: receipt.id },
      data: {
        outcome: result.status === "sent" ? "sent" : `skipped:${result.reason ?? "unknown"}`,
        // Refused by the rate limit: give the day's key back so a later tick retries.
        ...(rateLimited ? { dedupeKey: null } : {}),
      },
    })
    .catch((err: unknown) => {
      logDbFailure("[DUE] bundle receipt settle failed", err, { ids: { userId } });
    });
  return result.status === "sent" ? "sent" : "held";
}
