/**
 * A mail that could not be sent stays (FAILED_SEND_KEPT_ENABLED, off by default):
 * its text is kept on its HeldSend row for the person to open or discard, for
 * UNSENT_KEPT_DAYS. It is never sent again by itself. Its files are not kept,
 * only their names.
 *
 * Two states. "not_sent": the provider said no, or was never asked. "unconfirmed":
 * no answer came (a timeout, a cut-off), so it may have left: look in Sent.
 *
 * The person is told once, without the text or an address in it.
 */

import type { UnsentMail } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { featureOpenTo } from "../config.js";
import { prisma } from "../db.js";
import {
  getUserNotificationLanguage,
  type NotificationLanguage,
} from "../notify/notification-strings.js";
import { sendPushNotification } from "../notify/push.js";
import { logDbFailure } from "../report-db-failure.js";
import { pushNotification } from "../websocket.js";
import { replyEnvelopeFor } from "./reply-send.js";
import type {
  HeldComposePayload,
  HeldForwardPayload,
  HeldNewMessagePayload,
  HeldReplyPayload,
} from "./send-queue.js";

export const FAILED_SEND_KEPT_FLAG = "FAILED_SEND_KEPT_ENABLED";
export const FAILED_SEND_KEPT_FLAGS = [FAILED_SEND_KEPT_FLAG] as const;
export const UNSENT_KEPT_DAYS = 30;
const KEPT_MS = UNSENT_KEPT_DAYS * 86_400_000;
const LIST_MAX = 50;
const LINK = "/";
const UNIQUE_VIOLATION = "P2002";

/** No answer is not a no: these may have left. */
const UNCONFIRMED: ReadonlySet<string | null> = new Set(["OUTCOME_UNKNOWN", "SEND_FAILED"]);

export function failedSendKeptFor(userId: string): boolean {
  return featureOpenTo(userId, FAILED_SEND_KEPT_FLAGS);
}

/** Drop the files' bytes from kept rows, in the transaction that marks them FAILED. */
export function dropFileBytes(ids: readonly string[]): Prisma.PrismaPromise<number> {
  return prisma.$executeRaw`
    UPDATE "HeldSend" SET payload = (payload - 'attachments') || jsonb_build_object('files', (
      SELECT COALESCE(jsonb_agg(f.item->'filename' ORDER BY f.n), '[]'::jsonb)
      FROM jsonb_array_elements(payload->'attachments') WITH ORDINALITY f(item, n)
    ))
    WHERE id = ANY(${[...ids]}) AND payload ? 'attachments'`;
}

/** Oldest `sendAt` whose text is still kept. */
const keptSince = (now: Date) => new Date(now.getTime() - KEPT_MS);

/**
 * Delete the texts whose time is over. Not behind the switch: what was kept
 * while it was on must still go once it is off.
 */
export async function purgeUnsentMail(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.heldSend.updateMany({
    where: { status: "FAILED", sendAt: { lt: keptSince(now) }, payload: { not: Prisma.DbNull } },
    data: { payload: Prisma.DbNull },
  });
  return count;
}

type StoredFiles = { files?: string[] };
type Row = {
  id: string;
  kind: string;
  linkedInboxAccountId: string | null;
  payload: Prisma.JsonValue;
  errorCode: string | null;
  sendAt: Date;
  completedAt: Date | null;
};
type Content = Pick<
  UnsentMail,
  "to" | "cc" | "bcc" | "subject" | "body" | "note" | "answersEmailId" | "files"
>;

const named = (stored: StoredFiles) => (stored.files ?? []).map((name) => ({ name }));

/** The text of a stored row; a reply's recipient and subject come from the answered mail. */
function contentOf(
  row: Row,
  answered: ReadonlyMap<string, { from: string; subject: string }>,
): Content | null {
  const payload = row.payload as unknown;
  if (row.kind === "send" || row.kind === "compose") {
    const p = payload as (HeldNewMessagePayload | HeldComposePayload) & StoredFiles;
    return {
      to: p.to,
      cc: p.cc ?? [],
      bcc: p.bcc ?? [],
      subject: p.subject,
      body: p.body,
      note: null,
      answersEmailId: p.originalEmailId ?? null,
      files: named(p),
    };
  }
  if (row.kind === "forward") {
    const p = payload as HeldForwardPayload & StoredFiles;
    return {
      to: p.request.to,
      cc: [...p.request.cc],
      bcc: [...p.request.bcc],
      subject: p.subject,
      body: p.body,
      note: p.request.note,
      answersEmailId: p.mail.id,
      files: named(p),
    };
  }
  if (row.kind !== "reply") return null;
  const p = payload as HeldReplyPayload;
  const mail = answered.get(p.emailId);
  const { to, subject } = mail ? replyEnvelopeFor(mail) : { to: "", subject: "" };
  return {
    to,
    cc: [],
    bcc: [],
    subject,
    body: p.body,
    note: null,
    answersEmailId: p.emailId,
    files: [],
  };
}

/** The caller's own mails that could not be sent, newest first. */
export async function listUnsentMail(
  userId: string,
  now: Date = new Date(),
): Promise<UnsentMail[]> {
  const rows: Row[] = await prisma.heldSend.findMany({
    where: {
      userId,
      status: "FAILED",
      sendAt: { gte: keptSince(now) },
      payload: { not: Prisma.DbNull },
    },
    orderBy: { sendAt: "desc" },
    take: LIST_MAX,
    select: {
      id: true,
      kind: true,
      linkedInboxAccountId: true,
      payload: true,
      errorCode: true,
      sendAt: true,
      completedAt: true,
    },
  });
  const replies = rows.filter((row) => row.kind === "reply");
  const mails =
    replies.length === 0
      ? []
      : await prisma.emailMessage.findMany({
          where: {
            userId,
            id: { in: replies.map((row) => (row.payload as unknown as HeldReplyPayload).emailId) },
          },
          select: { id: true, from: true, subject: true },
        });
  const answered = new Map(mails.map((mail) => [mail.id, mail]));
  return rows.flatMap((row) => {
    const content = contentOf(row, answered);
    if (!content) return [];
    return {
      id: row.id,
      state: UNCONFIRMED.has(row.errorCode) ? ("unconfirmed" as const) : ("not_sent" as const),
      reason: row.errorCode,
      kind: row.kind as UnsentMail["kind"],
      fromInboxId: row.linkedInboxAccountId,
      ...content,
      failedAt: (row.completedAt ?? row.sendAt).toISOString(),
      keptUntil: new Date(row.sendAt.getTime() + KEPT_MS).toISOString(),
    };
  });
}

const noticeKey = (id: string) => `unsent-mail:${id}`;

/** Take the notice back: the mail was discarded, or it left after all. */
export async function forgetUnsentNotice(userId: string, id: string): Promise<void> {
  await prisma.notification.deleteMany({ where: { userId, dedupeKey: noticeKey(id) } });
}

/** Delete the text of the caller's own mail. False = none of theirs is kept under this id. */
export async function discardUnsentMail(userId: string, id: string): Promise<boolean> {
  const { count } = await prisma.heldSend.updateMany({
    where: { id, userId, status: "FAILED", payload: { not: Prisma.DbNull } },
    data: { payload: Prisma.DbNull },
  });
  if (count === 0) return false;
  await forgetUnsentNotice(userId, id);
  return true;
}

type Copy = { title: string; message: string };
export const UNSENT_COPY: Record<NotificationLanguage, Record<UnsentMail["state"], Copy>> = {
  en: {
    not_sent: {
      title: "A mail was not sent",
      message: "What you wrote is kept. Open Klorn to send it again or discard it.",
    },
    unconfirmed: {
      title: "A mail may not have been sent",
      message: "Klorn could not confirm it. Check your Sent folder before you send it again.",
    },
  },
  ko: {
    not_sent: {
      title: "보내지 못한 메일이 있어요",
      message: "쓴 글은 남아 있어요. Klorn을 열어 다시 보내거나 버릴 수 있어요.",
    },
    unconfirmed: {
      title: "메일이 나갔는지 확인하지 못했어요",
      message: "이미 나갔을 수 있어요. 다시 보내기 전에 보낸편지함을 확인해 주세요.",
    },
  },
  zh: {
    not_sent: {
      title: "有一封邮件未能发送",
      message: "您写的内容已保留。打开 Klorn 可重新发送或丢弃。",
    },
    unconfirmed: {
      title: "无法确认邮件是否已发出",
      message: "邮件可能已经发出。重试前请先查看已发送邮件。",
    },
  },
};

/**
 * Tell the person once: bell, open clients, devices. Best effort, never thrown:
 * the mail is on the list whether or not the notice arrives.
 */
export async function tellUnsent(
  userId: string,
  id: string,
  errorCode: string | null,
): Promise<void> {
  try {
    const kept = await prisma.heldSend.count({
      where: { id, userId, payload: { not: Prisma.DbNull } },
    });
    if (kept === 0) return;
    const state = UNCONFIRMED.has(errorCode) ? "unconfirmed" : "not_sent";
    const { title, message } = UNSENT_COPY[await getUserNotificationLanguage(userId)][state];
    const row = await prisma.notification.create({
      data: { userId, type: "email", dedupeKey: noticeKey(id), title, message, link: LINK },
      select: { id: true, createdAt: true },
    });
    pushNotification(userId, {
      id: row.id,
      type: "email",
      title,
      message,
      createdAt: row.createdAt.toISOString(),
      link: LINK,
    });
    await sendPushNotification(
      userId,
      { title, body: message, url: LINK, notificationId: row.id },
      "system",
    );
  } catch (err) {
    if ((err as { code?: string })?.code === UNIQUE_VIOLATION) return;
    logDbFailure("[UNSENT-MAIL] notice failed", err, { ids: { id } });
  }
}
