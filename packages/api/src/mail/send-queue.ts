/**
 * Undo send (MAIL_V3, docs/design/redesign-2026-12/mail.md §12 A3).
 *
 * A user-initiated send — POST /api/email/send, /compose, /:id/reply, /:id/forward, and a
 * chat-approved `send_email` — is held for the user's `sendDelaySeconds`
 * (0–30; null = 10 while MAIL_V3 is open to the user) before it leaves, so
 * POST /api/email/outbox/:id/cancel can take it back. While MAIL_V3 is closed
 * to the user the delay is 0 and nothing here runs: every route sends exactly
 * as before the flag existed.
 *
 * Two holds, one cancel:
 * - The mail routes write a HeldSend row with the bytes to send. When the hold
 *   runs out the row is claimed (CAS HELD → SENDING) and sent through the same
 *   code an immediate send uses (manual-send.ts, reply-send.ts), so the
 *   ActionReceipt is written at the actual send, from the stored bytes, and a
 *   cancelled send leaves no receipt at all.
 * - A chat-approved send already has a durable queue, ActionOutbox: its row is
 *   written with `nextAttemptAt` = the end of the hold and the inline attempt
 *   is skipped. Its receipt is still minted at /approve from the approved bytes
 *   and verified at execution (tool-executor) — the floor is unchanged; a
 *   cancel dead-letters the row before any attempt, so nothing is sent.
 * Both are claimed with a compare-and-set, so a cancel and a flush can never
 * both win: whichever flips the row first decides it.
 *
 * Restart policy: whoever pressed Undo while the API was away could not reach
 * it, so a held item gets its undo time once more, counted from the start: the
 * user's own delay, at least 10 s and at most the longest one there is. Then it
 * leaves, once. It never waits for anything else, so the mail is never lost.
 * A HeldSend left SENDING by a crash mid-send is NOT retried (the provider may
 * have accepted it): at boot, or by the sweep once it is stale, it is marked FAILED with OUTCOME_UNKNOWN, which clients
 * show as "may have been sent, check Sent".
 *
 * Held mails of one IMAP mailbox leave one after another, each HELD until its
 * own turn (held-line.ts).
 *
 * Timers are in-process (one per held row) with a slow sweep as the backstop,
 * so a send leaves within about a second of its time on a running instance.
 */

import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { OutboxRow } from "../agentcore/action-outbox.js";
import { CANCELLED_LAST_ERROR, withdrawApproval } from "../agentcore/withdrawn-approval.js";
import { flagMode } from "../config.js";
import { db, prisma } from "../db.js";
import { mayStartBackgroundWork } from "../handover/role.js";
import { track } from "../handover/running-work.js";
import { finishAlways } from "../handover/stop-signal.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { newWork } from "../work-context.js";
import { SMALL_MAIL_BYTES, takeAttachmentTurn } from "./attachment-turn.js";
import {
  type ForwardedEmail,
  type ForwardOutcome,
  type ForwardPayload,
  sendForward,
} from "./forward.js";
import {
  createHeldWithPieces,
  type HeldFiles,
  heldFileBytes,
  holdFiles,
  readHeldPieces,
} from "./held-files.js";
import { closeLines, inMailboxLine } from "./held-line.js";
import { IMAP_PROVIDERS } from "./imap-providers.js";
import { mailV3OpenTo } from "./mail-v3-flag.js";
import {
  loadFollowedMessage,
  type ManualSendOutcome,
  reloadAnsweredEmail,
  sendComposedMessage,
  sendNewMessage,
} from "./manual-send.js";
import type { MailAttachment } from "./providers/types.js";
import { sendReplyToEmail } from "./reply-send.js";
import { receiptUnavailable } from "./send-receipt.js";
import {
  dropFileBytes,
  FAILED_SEND_KEPT_FLAG,
  failedSendKeptFor,
  forgetUnsentNotice,
  purgeUnsentMail,
  tellUnsent,
} from "./unsent-mail.js";

export const SEND_DELAY_MAX_SECONDS = 30;
export const SEND_DELAY_DEFAULT_SECONDS = 10;
/** How often the backstop sweep looks for due rows a timer missed. */
const SWEEP_INTERVAL_MS = 30_000;
const ADOPT_BATCH = 500;
/** A SENDING row older than this was cut off mid-send. */
const STALE_SENDING_MS = 5 * 60_000;
const FLUSH_BATCH = 50;
const PURGE_INTERVAL_MS = 60 * 60_000;

export type HeldSendKind = "send" | "compose" | "reply" | "forward";

/** What a held /send stores: the bytes, the account, and the answered mail. */
export interface HeldNewMessagePayload {
  to: string;
  subject: string;
  body: string;
  originalEmailId: string | null;
  /** PEOPLE_HOME: the user's own sent mail this one follows up. */
  followUpGmailId?: string;
  /** COMPOSE_V2 Cc / Bcc; absent on rows held before it (and on one-recipient sends). */
  cc?: string[];
  bcc?: string[];
}

/** What a held /compose stores; attachments as base64 (cleared once terminal). */
export interface HeldComposePayload {
  to: string;
  subject: string;
  body: string;
  attachments: HeldFiles;
  /** What the files weigh; absent on rows held before attachments took turns. */
  fileBytes?: number;
  /** COMPOSE_V2: the answered mail, Cc / Bcc; absent on rows held before it. */
  originalEmailId?: string;
  cc?: string[];
  bcc?: string[];
}

/** What a held /:id/reply stores: the caller's own EmailMessage id and the body. */
export interface HeldReplyPayload {
  emailId: string;
  body: string;
}

/** What a held /:id/forward stores: the finished message, so nothing is rebuilt at the send. */
export interface HeldForwardPayload {
  mail: Pick<ForwardedEmail, "id" | "gmailId">;
  request: ForwardPayload;
  subject: string;
  body: string;
  attachments: HeldFiles;
  attachmentCount: number;
  bindContent: boolean;
  fileBytes: number;
}

/** A send delay the user may store: an integer 0–30, or null (the default). */
export function parseSendDelaySeconds(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
  if (value < 0 || value > SEND_DELAY_MAX_SECONDS) return undefined;
  return value;
}

/** The delay that applies: 0 while MAIL_V3 is closed to the user, else stored ?? 10. */
export function effectiveSendDelaySeconds(userId: string, stored: number | null): number {
  if (!mailV3OpenTo(userId)) return 0;
  if (stored === null) return SEND_DELAY_DEFAULT_SECONDS;
  return Math.min(SEND_DELAY_MAX_SECONDS, Math.max(0, Math.trunc(stored)));
}

/**
 * The user's send delay in seconds. No database read while MAIL_V3 is closed
 * to them, so the send routes do exactly what they did before the flag.
 */
export async function sendDelayFor(userId: string): Promise<number> {
  if (!mailV3OpenTo(userId)) return 0;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { sendDelaySeconds: true },
  });
  return effectiveSendDelaySeconds(userId, user?.sendDelaySeconds ?? null);
}

/** What a held send answers the client with (HTTP 202). */
export interface HeldSendWire {
  held: true;
  outboxId: string;
  sendAt: string;
  delaySeconds: number;
}

const timers = new Map<string, NodeJS.Timeout>();

function scheduleTimer(id: string, sendAt: Date, run: () => Promise<unknown>): void {
  // Not live (an update is under way): the live process reads the row and sends
  // it at its time (adoptHeldSends). Two timers would only race for the claim.
  if (!mayStartBackgroundWork()) return;
  const wait = Math.max(0, sendAt.getTime() - Date.now());
  const existing = timers.get(id);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    timers.delete(id);
    void track("held-send", finishAlways(run)).catch((err) => {
      logDbFailure("[SEND-QUEUE] held send flush failed", err, { level: "error", ids: { id } });
    });
  }, wait);
  // Never keeps the process alive on its own (tests, shutdown).
  timer.unref?.();
  timers.set(id, timer);
}

function clearTimer(id: string): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
}

/** Hold a mail-route send; it leaves at `now + delaySeconds` unless cancelled. */
export async function holdSend(input: {
  /** The row's id, when the caller already wrote it down (free-send-limit.ts). */
  id?: string;
  userId: string;
  kind: Exclude<HeldSendKind, "forward">;
  linkedInboxAccountId: string | null;
  payload: HeldNewMessagePayload | HeldComposePayload | HeldReplyPayload;
  delaySeconds: number;
  now?: Date;
}): Promise<HeldSendWire> {
  const now = input.now ?? new Date();
  const sendAt = new Date(now.getTime() + input.delaySeconds * 1000);
  const row = await prisma.heldSend.create({
    data: {
      ...(input.id ? { id: input.id } : {}),
      userId: input.userId,
      kind: input.kind,
      linkedInboxAccountId: input.linkedInboxAccountId,
      payload: input.payload as unknown as Prisma.InputJsonValue,
      status: "HELD",
      sendAt,
    },
    select: { id: true },
  });
  scheduleTimer(row.id, sendAt, () => flushHeldSend(row.id));
  return {
    held: true,
    outboxId: row.id,
    sendAt: sendAt.toISOString(),
    delaySeconds: input.delaySeconds,
  };
}

/** Files above this go to the database in pieces (held-files.ts). */
const IN_PIECES_BYTES = 1024 * 1024;

/** What a held row stores of its files; `inPieces` = their bytes are filled in after it. */
function storedFiles(files: readonly MailAttachment[]): {
  inPieces: boolean;
  stored: { fileBytes: number; attachments: HeldFiles };
} {
  const fileBytes = files.reduce((sum, file) => sum + file.content.length, 0);
  const inPieces = fileBytes > IN_PIECES_BYTES;
  const attachments = inPieces
    ? files.map(({ filename, mimeType }) => ({ filename, mimeType, contentBase64: "" }))
    : holdFiles(files);
  return { inPieces, stored: { fileBytes, attachments } };
}

/**
 * The row id of one forward the user asked for. The same request (the client's
 * id and everything it sends) always gives the same id, and the id is the primary
 * key: a second try after a lost answer finds the first row instead of making a
 * second mail. Anything changed in between is another request.
 */
export function requestedSendId(userId: string, clientRequestId: string, request: unknown): string {
  const hex = createHash("sha256")
    .update(JSON.stringify(["held-send", userId, clientRequestId, request]))
    .digest("hex");
  // The shape of the other rows' ids (a version 8 UUID: made from own data).
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `a${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

/** What a second try with the same request id is answered. */
export type RequestedSendReplay =
  | { kind: "held"; wire: HeldSendWire }
  | { kind: "sent"; response: unknown }
  | { kind: "outcome_unknown" };

/**
 * The answer for a request whose row is already there, or null when it is new. A
 * held one is answered as the first time, also once it left: the client asks the
 * row for the result either way. One that left at once has its own result.
 */
export async function replayRequestedSend(
  userId: string,
  id: string,
): Promise<RequestedSendReplay | null> {
  const row = await prisma.heldSend.findFirst({
    where: { id, userId },
    select: { sendAt: true, createdAt: true, status: true, result: true },
  });
  if (!row) return null;
  const delaySeconds = Math.round((row.sendAt.getTime() - row.createdAt.getTime()) / 1000);
  if (delaySeconds > 0) {
    const sendAt = row.sendAt.toISOString();
    return { kind: "held", wire: { held: true, outboxId: id, sendAt, delaySeconds } };
  }
  if (row.status === "SENT" && row.result) return { kind: "sent", response: row.result };
  return { kind: "outcome_unknown" };
}

function isDuplicateId(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

/**
 * Hold a finished forward with its files. With a requested id (requestedSendId) a
 * row that is already there is answered as it is and nothing is written.
 */
export async function holdForward(input: {
  userId: string;
  id: string | null;
  linkedInboxAccountId: string | null;
  payload: Omit<HeldForwardPayload, "attachments" | "fileBytes">;
  files: readonly MailAttachment[];
  delaySeconds: number;
}): Promise<HeldSendWire> {
  const { userId, linkedInboxAccountId, files, delaySeconds } = input;
  const id = input.id ?? randomUUID();
  const { inPieces, stored } = storedFiles(files);
  const payload: HeldForwardPayload = { ...input.payload, ...stored };
  const sendAt = new Date(Date.now() + delaySeconds * 1000);
  const data = {
    id,
    userId,
    kind: "forward" satisfies HeldSendKind,
    linkedInboxAccountId,
    payload: payload as unknown as Prisma.InputJsonValue,
    status: "HELD" as const,
    sendAt,
  };
  try {
    if (inPieces) await createHeldWithPieces(data, files);
    else await prisma.heldSend.create({ data, select: { id: true } });
  } catch (err) {
    const first = isDuplicateId(err) ? await replayRequestedSend(userId, id) : null;
    if (first?.kind !== "held") throw err;
    return first.wire;
  }
  scheduleTimer(id, sendAt, () => flushHeldSend(id));
  return { held: true, outboxId: id, sendAt: sendAt.toISOString(), delaySeconds };
}

/** Hold a new mail with its files, as `holdSend` holds the rest. */
export async function holdCompose(input: {
  /** As holdSend's. */
  id?: string;
  userId: string;
  linkedInboxAccountId: string | null;
  payload: Omit<HeldComposePayload, "attachments" | "fileBytes">;
  files: readonly MailAttachment[];
  delaySeconds: number;
}): Promise<HeldSendWire> {
  const { userId, linkedInboxAccountId, files, delaySeconds } = input;
  const { inPieces, stored } = storedFiles(files);
  const payload: HeldComposePayload = { ...input.payload, ...stored };
  if (!inPieces) {
    return holdSend({
      id: input.id,
      userId,
      kind: "compose",
      linkedInboxAccountId,
      payload,
      delaySeconds,
    });
  }
  const id = input.id ?? randomUUID();
  const sendAt = new Date(Date.now() + delaySeconds * 1000);
  await createHeldWithPieces(
    {
      id,
      userId,
      kind: "compose" satisfies HeldSendKind,
      linkedInboxAccountId,
      payload: payload as unknown as Prisma.InputJsonValue,
      status: "HELD",
      sendAt,
    },
    files,
  );
  scheduleTimer(id, sendAt, () => flushHeldSend(id));
  return { held: true, outboxId: id, sendAt: sendAt.toISOString(), delaySeconds };
}

/**
 * A forward that leaves at once (no undo delay) under a requested id: its row is
 * SENDING from the start, with no payload, so a second try finds it and a crash
 * leaves "may have been sent" (settleStaleSending). False when the id was taken.
 */
export async function openRequestedSend(input: {
  userId: string;
  id: string;
  linkedInboxAccountId: string | null;
}): Promise<boolean> {
  try {
    await prisma.heldSend.create({
      data: { ...input, kind: "forward", status: "SENDING", sendAt: new Date() },
      select: { id: true },
    });
    return true;
  } catch (err) {
    if (isDuplicateId(err)) return false;
    throw err;
  }
}

/** Record how it ended; one that certainly did not leave is forgotten, so it can be tried again. */
export async function closeRequestedSend(
  id: string,
  outcome: ForwardOutcome | null,
): Promise<void> {
  const settled: Settled = outcome
    ? settledFromManual(outcome)
    : { status: "FAILED", result: null, errorCode: "OUTCOME_UNKNOWN" };
  if (settled.status === "FAILED" && settled.errorCode !== "OUTCOME_UNKNOWN") {
    await prisma.heldSend.deleteMany({ where: { id } });
    return;
  }
  await settleRow(id, settled);
}

/** With FAILED_SEND_KEPT_ENABLED open a mail that failed keeps its text (unsent-mail.ts). */
async function settleHeld(id: string, userId: string, settled: Settled): Promise<void> {
  const keeps = failedSendKeptFor(userId);
  if (!keeps || settled.status === "SENT") {
    await settleRow(id, settled);
    // It may have been called unconfirmed before its late answer.
    if (keeps) await forgetUnsentNotice(userId, id);
    return;
  }
  const { status, errorCode, result } = settled;
  await prisma.$transaction([
    prisma.heldSend.update({
      where: { id },
      data: {
        status,
        errorCode,
        result: (result ?? Prisma.DbNull) as Prisma.InputJsonValue,
        completedAt: new Date(),
      },
    }),
    dropFileBytes([id]),
  ]);
  await tellUnsent(userId, id, errorCode);
}

async function settleRow(id: string, settled: Settled): Promise<void> {
  await prisma.heldSend.update({
    where: { id },
    data: {
      status: settled.status,
      result: (settled.result ?? Prisma.DbNull) as Prisma.InputJsonValue,
      errorCode: settled.errorCode,
      // The bytes are not kept once the row is terminal.
      payload: Prisma.DbNull,
      completedAt: new Date(),
    },
  });
}

/** The fixed codes a flushed send can fail with (stored in errorCode). */
export type HeldSendErrorCode =
  | "RECEIPT_UNAVAILABLE"
  | "OUTCOME_UNKNOWN"
  | "UNSUPPORTED"
  | "REFUSED"
  | "SEND_FAILED"
  | "INBOX_UNLINKED"
  | "EMAIL_NOT_FOUND";

interface Settled {
  status: "SENT" | "FAILED";
  result: Record<string, unknown> | null;
  errorCode: HeldSendErrorCode | null;
}

function settledFromManual(outcome: ManualSendOutcome | ForwardOutcome): Settled {
  switch (outcome.kind) {
    case "sent":
      return { status: "SENT", result: outcome.response, errorCode: null };
    case "receipt_unavailable":
      receiptUnavailable("held");
      return { status: "FAILED", result: null, errorCode: "RECEIPT_UNAVAILABLE" };
    case "outcome_unknown":
      return { status: "FAILED", result: null, errorCode: "OUTCOME_UNKNOWN" };
    case "unsupported":
      return { status: "FAILED", result: { error: outcome.error }, errorCode: "UNSUPPORTED" };
    case "refused":
      return {
        status: "FAILED",
        result: outcome.result as Record<string, unknown>,
        errorCode: "REFUSED",
      };
    case "failed":
      return { status: "FAILED", result: null, errorCode: "SEND_FAILED" };
  }
}

/** The linked inbox is still the caller's (it may have been unlinked during the hold). */
async function stillOwnsInbox(userId: string, linkedId: string | null): Promise<boolean> {
  if (!linkedId) return true;
  const row = await prisma.linkedInboxAccount.findFirst({
    where: { id: linkedId, userId },
    select: { id: true },
  });
  return Boolean(row);
}

async function executeHeld(row: {
  id: string;
  userId: string;
  kind: string;
  linkedInboxAccountId: string | null;
  payload: unknown;
}): Promise<Settled> {
  const userId = row.userId;
  const linkedId = row.linkedInboxAccountId;
  if (!(await stillOwnsInbox(userId, linkedId))) {
    return { status: "FAILED", result: null, errorCode: "INBOX_UNLINKED" };
  }
  if (row.kind === "send") {
    const p = row.payload as HeldNewMessagePayload;
    const original = p.originalEmailId
      ? await reloadAnsweredEmail(userId, p.originalEmailId)
      : null;
    const followUp = p.followUpGmailId
      ? await loadFollowedMessage(userId, p.followUpGmailId)
      : null;
    return settledFromManual(
      await sendNewMessage({
        userId,
        to: p.to,
        subject: p.subject,
        body: p.body,
        cc: p.cc,
        bcc: p.bcc,
        linkedId,
        original,
        followUp,
      }),
    );
  }
  if (row.kind === "compose") {
    const stored = await readHeldPieces<HeldComposePayload>(row.id);
    if (!stored) return { status: "FAILED", result: null, errorCode: "SEND_FAILED" };
    const p = stored.payload;
    const original = p.originalEmailId
      ? await reloadAnsweredEmail(userId, p.originalEmailId)
      : null;
    return settledFromManual(
      await sendComposedMessage({
        userId,
        to: p.to,
        subject: p.subject,
        body: p.body,
        cc: p.cc,
        bcc: p.bcc,
        original,
        linkedId,
        attachments: stored.attachments,
      }),
    );
  }
  if (row.kind === "forward") {
    const stored = await readHeldPieces<HeldForwardPayload>(row.id);
    if (!stored) return { status: "FAILED", result: null, errorCode: "SEND_FAILED" };
    const p = stored.payload;
    return settledFromManual(
      await sendForward({
        userId,
        mail: { ...p.mail, linkedInboxAccountId: linkedId },
        payload: p.request,
        message: { subject: p.subject, body: p.body, attachments: stored.attachments },
        bindContent: p.bindContent,
        attachmentCount: p.attachmentCount,
      }),
    );
  }
  if (row.kind !== "reply") {
    // A row this version does not know (written by a newer one): refused, never
    // read as a reply, whose payload it is not.
    captureDbFailure("[SEND-QUEUE] unknown held kind", new Error("unknown held kind"), {
      tags: { scope: "email.send-queue.unknown-kind" },
      extra: { userId, kind: row.kind },
    });
    return { status: "FAILED", result: null, errorCode: "UNSUPPORTED" };
  }
  const p = row.payload as HeldReplyPayload;
  const outcome = await sendReplyToEmail({
    userId,
    emailRef: p.emailId,
    body: p.body,
    receipt: "if-enabled",
    route: "reply",
  });
  switch (outcome.kind) {
    case "sent":
      return { status: "SENT", result: outcome.response, errorCode: null };
    case "not_found":
      return { status: "FAILED", result: null, errorCode: "EMAIL_NOT_FOUND" };
    case "receipt_unavailable":
      receiptUnavailable("held");
      return { status: "FAILED", result: null, errorCode: "RECEIPT_UNAVAILABLE" };
    case "outcome_unknown":
      return { status: "FAILED", result: null, errorCode: "OUTCOME_UNKNOWN" };
    case "unsupported":
      return { status: "FAILED", result: { error: outcome.error }, errorCode: "UNSUPPORTED" };
    default:
      return { status: "FAILED", result: null, errorCode: "REFUSED" };
  }
}

/**
 * Send one held row now, if it is still HELD (and, unless `force`, due). The
 * CAS claim is the single gate between this, a second instance and a cancel.
 * Never throws for a send failure: the row records it.
 */
export async function flushHeldSend(
  id: string,
  options: { now?: Date; force?: boolean } = {},
): Promise<"sent" | "failed" | "skipped"> {
  // Its turn comes before the claim: a mail that waited is still HELD, so it can
  // be taken back until it really starts to leave.
  const send = async () => {
    const release = await takeAttachmentTurn(await heldFileBytes(id));
    try {
      return await flushClaimed(id, options);
    } finally {
      release?.();
    }
  };
  const mailbox = await imapMailboxOf(id);
  if (!mailbox) return send();
  return (await inMailboxLine(mailbox, id, send)) ?? "skipped";
}

/** The linked row a held mail leaves from when that is an IMAP mailbox, else null. */
async function imapMailboxOf(id: string): Promise<string | null> {
  const held = await prisma.heldSend.findUnique({
    where: { id },
    select: { userId: true, linkedInboxAccountId: true },
  });
  if (!held?.linkedInboxAccountId) return null;
  const inbox = await prisma.linkedInboxAccount.findFirst({
    where: { id: held.linkedInboxAccountId, userId: held.userId },
    select: { id: true, provider: true },
  });
  return inbox && Object.hasOwn(IMAP_PROVIDERS, inbox.provider) ? inbox.id : null;
}

async function flushClaimed(
  id: string,
  options: { now?: Date; force?: boolean },
): Promise<"sent" | "failed" | "skipped"> {
  const now = options.now ?? new Date();
  const claim = await prisma.heldSend.updateMany({
    where: { id, status: "HELD", ...(options.force ? {} : { sendAt: { lte: now } }) },
    data: { status: "SENDING" },
  });
  if (claim.count === 0) return "skipped";
  clearTimer(id);
  const head = await prisma.heldSend.findUnique({
    where: { id },
    select: { userId: true, kind: true, linkedInboxAccountId: true },
  });
  if (!head) return "skipped";
  let settled: Settled;
  try {
    // A payload with files is read piece by piece (executeHeld).
    const payload =
      head.kind === "compose" || head.kind === "forward"
        ? null
        : (await prisma.heldSend.findUnique({ where: { id }, select: { payload: true } }))?.payload;
    settled = await executeHeld({ ...head, id, payload });
  } catch (err) {
    // A receipt mismatch or an unexpected provider error: nothing more is
    // known than that this send did not complete here. Not retried.
    captureDbFailure("[SEND-QUEUE] held send threw", err, {
      tags: { scope: "email.send-queue.flush" },
      extra: { userId: head.userId, kind: head.kind },
    });
    settled = { status: "FAILED", result: null, errorCode: "SEND_FAILED" };
  }
  await settleHeld(id, head.userId, settled);
  return settled.status === "SENT" ? "sent" : "failed";
}

export type CancelOutcome =
  | { kind: "cancelled" }
  | { kind: "not_found" }
  | { kind: "too_late"; status: string };

/**
 * Take a held send back. The id is a HeldSend (mail routes) or an ActionOutbox
 * row (a chat-approved send); either way only the caller's own row, and only
 * while it has not started to leave. Another user's id is not_found.
 */
export async function cancelHeldSend(
  userId: string,
  id: string,
  now: Date = new Date(),
): Promise<CancelOutcome> {
  const held = await prisma.heldSend.updateMany({
    where: { id, userId, status: "HELD" },
    data: { status: "CANCELLED", payload: Prisma.DbNull, completedAt: now },
  });
  if (held.count === 1) {
    clearTimer(id);
    return { kind: "cancelled" };
  }
  const existing = await prisma.heldSend.findFirst({
    where: { id, userId },
    select: { status: true },
  });
  if (existing) return { kind: "too_late", status: existing.status };
  return cancelHeldChatSend(userId, id, now);
}

/** A chat-approved send still inside its hold: never attempted, due in the future. */
function heldChatSendWhere(now: Date) {
  return {
    toolName: "send_email",
    status: "QUEUED" as const,
    attempts: 0,
    nextAttemptAt: { gt: now },
  };
}

async function cancelHeldChatSend(userId: string, id: string, now: Date): Promise<CancelOutcome> {
  const claim = await db.actionOutbox.updateMany({
    where: { id, userId, ...heldChatSendWhere(now) },
    data: {
      status: "DEAD",
      lastError: CANCELLED_LAST_ERROR,
      completedAt: now,
    },
  });
  if (claim.count === 1) {
    clearTimer(id);
    const row = await db.actionOutbox.findUnique({
      where: { id },
      select: { pendingActionId: true },
    });
    // If this write fails, the outbox's next pass repeats it (settleUnreportedEnds).
    if (row) await withdrawApproval(row.pendingActionId, userId);
    return { kind: "cancelled" };
  }
  const existing = await db.actionOutbox.findFirst({
    where: { id, userId, toolName: "send_email" },
    select: { status: true },
  });
  return existing ? { kind: "too_late", status: existing.status } : { kind: "not_found" };
}

/** The status of the caller's own held send (either kind), or null. */
export async function heldSendStatus(
  userId: string,
  id: string,
): Promise<{
  status: string;
  sendAt: string | null;
  errorCode: string | null;
  result: unknown;
} | null> {
  const row = await prisma.heldSend.findFirst({
    where: { id, userId },
    select: { status: true, sendAt: true, errorCode: true, result: true },
  });
  if (row) {
    return {
      status: row.status,
      sendAt: row.status === "HELD" ? row.sendAt.toISOString() : null,
      errorCode: row.errorCode,
      result: row.result ?? null,
    };
  }
  const outbox = await db.actionOutbox.findFirst({
    where: { id, userId, toolName: "send_email" },
    select: { status: true, nextAttemptAt: true, attempts: true, result: true, lastError: true },
  });
  if (!outbox) return null;
  const held = outbox.status === "QUEUED" && outbox.attempts === 0;
  return {
    status: chatSendStatus(outbox.status, outbox.attempts, outbox.lastError),
    sendAt: held ? outbox.nextAttemptAt.toISOString() : null,
    errorCode:
      outbox.status === "DEAD" && outbox.lastError?.includes("SEND_OUTCOME_UNKNOWN")
        ? ("OUTCOME_UNKNOWN" satisfies HeldSendErrorCode)
        : null,
    result: null,
  };
}

/** An ActionOutbox row's state in the held-send vocabulary. */
function chatSendStatus(status: string, attempts: number, lastError: string | null): string {
  if (status === "DEAD") return lastError?.startsWith("[cancelled]") ? "CANCELLED" : "FAILED";
  if (status === "COMPLETED") return "SENT";
  if (status === "QUEUED" && attempts === 0) return "HELD";
  return "SENDING";
}

/**
 * When a chat-approved send_email should run: null = at once (the inline
 * attempt, as before), else the end of the user's hold.
 */
export async function chatSendHoldUntil(
  userId: string,
  toolName: string,
  now: Date = new Date(),
): Promise<Date | null> {
  if (toolName !== "send_email") return null;
  const delay = await sendDelayFor(userId);
  return delay > 0 ? new Date(now.getTime() + delay * 1000) : null;
}

/** Run a held chat send when its hold runs out (the outbox worker is the backstop). */
export function scheduleHeldChatSend(outboxId: string, sendAt: Date): void {
  scheduleTimer(outboxId, sendAt, async () => {
    const row = (await db.actionOutbox.findUnique({ where: { id: outboxId } })) as OutboxRow | null;
    if (!row || row.status !== "QUEUED") return;
    // Make it due, then claim it the one way every outbox row is run.
    await db.actionOutbox.updateMany({
      where: { id: outboxId, status: "QUEUED", attempts: 0 },
      data: { nextAttemptAt: new Date() },
    });
    // Lazy: the outbox pulls in the whole tool executor, which the mail routes
    // (and their tests) must not load just to hold a send.
    const { claimAndRunOutboxRow } = await import("../agentcore/action-outbox.js");
    await claimAndRunOutboxRow(row);
  });
}

/** Send every HELD row that is due. */
export async function flushDueHeldSends(options: { now?: Date } = {}): Promise<number> {
  const now = options.now ?? new Date();
  const due = await prisma.heldSend.findMany({
    where: { status: "HELD", sendAt: { lte: now } },
    orderBy: { sendAt: "asc" },
    take: FLUSH_BATCH,
    select: { id: true },
  });
  // Two lines, each one mail after the other: a mail with files may have to wait
  // for its turn, and the ones without must not wait behind it.
  const plain: string[] = [];
  const withFiles: string[] = [];
  for (const { id } of due) {
    ((await heldFileBytes(id)) > SMALL_MAIL_BYTES ? withFiles : plain).push(id);
  }
  const flushEach = async (ids: readonly string[]) => {
    let flushed = 0;
    for (const id of ids) {
      const outcome = await flushHeldSend(id, { now });
      if (outcome !== "skipped") flushed += 1;
    }
    return flushed;
  };
  const [first, second] = await Promise.all([flushEach(plain), flushEach(withFiles)]);
  return first + second;
}

/**
 * Mark rows cut off mid-send FAILED/OUTCOME_UNKNOWN; they are never resent.
 *
 * Their receipts say UNKNOWN in the same step. A receipt does not name its held
 * row, and needs not: one still PENDING this late is as unknown, whether its
 * mail was held or left at once. A receipt written some seconds after its row
 * was claimed follows with the next sweep. A send that ends later than this
 * still says SENT, in its row (settleRow) and in its receipt.
 */
export async function settleStaleSending(now: Date): Promise<void> {
  const before = new Date(now.getTime() - STALE_SENDING_MS);
  const stale = { status: "SENDING", updatedAt: { lt: before } } as const;
  const cutOff = { status: "FAILED", errorCode: "OUTCOME_UNKNOWN", completedAt: now } as const;
  // Whose text stays (unsent-mail.ts). Nobody's while the switch is off.
  const kept =
    flagMode(FAILED_SEND_KEPT_FLAG) === "off"
      ? []
      : (
          await prisma.heldSend.findMany({ where: stale, select: { id: true, userId: true } })
        ).filter((row) => failedSendKeptFor(row.userId));
  const ids = kept.map((row) => row.id);
  await prisma.$transaction([
    ...(ids.length > 0
      ? [
          prisma.heldSend.updateMany({ where: { ...stale, id: { in: ids } }, data: cutOff }),
          dropFileBytes(ids),
        ]
      : []),
    prisma.heldSend.updateMany({ where: stale, data: { ...cutOff, payload: Prisma.DbNull } }),
    prisma.sendReceipt.updateMany({
      where: { status: "PENDING", createdAt: { lt: before } },
      data: { status: "UNKNOWN", completedAt: now },
    }),
  ]);
  for (const row of kept) await tellUnsent(row.userId, row.id, cutOff.errorCode);
}

/** Once at the start and once an hour: texts kept longer than they may be are deleted. */
let purgedAt = 0;
async function purgeKeptTexts(now: number = Date.now()): Promise<void> {
  if (now - purgedAt < PURGE_INTERVAL_MS) return;
  purgedAt = now;
  await purgeUnsentMail(new Date(now));
}

/** The undo time a held send gets again after a restart. */
export function undoTimeAfterRestart(held: { createdAt: Date; sendAt: Date }): number {
  const own = held.sendAt.getTime() - held.createdAt.getTime();
  // A row that was renewed before (a second restart) looks longer than it is.
  return Math.min(Math.max(own, SEND_DELAY_DEFAULT_SECONDS * 1000), SEND_DELAY_MAX_SECONDS * 1000);
}

/**
 * The restart policy, run once at boot: every held item gets its undo time once
 * more, and leaves then (adoptHeldSends, with the sweep behind it). A row cut
 * off mid-send is settled as outcome unknown.
 */
export async function renewHeldOnBoot(now: Date = new Date()): Promise<void> {
  await settleStaleSending(now);
  const minimum = new Date(now.getTime() + SEND_DELAY_DEFAULT_SECONDS * 1000);
  // A chat send does not record its delay: it gets the default.
  await db.actionOutbox.updateMany({
    where: {
      toolName: "send_email",
      status: "QUEUED",
      attempts: 0,
      nextAttemptAt: { lt: minimum },
    },
    data: { nextAttemptAt: minimum },
  });
  const held = await prisma.heldSend.findMany({
    where: { status: "HELD" },
    select: { id: true, createdAt: true, sendAt: true },
  });
  for (const row of held) {
    // Never earlier than its own time, however far ahead that is.
    const sendAt = new Date(now.getTime() + undoTimeAfterRestart(row));
    if (row.sendAt >= sendAt) continue;
    // Still HELD: a cancel in between wins.
    await prisma.heldSend.updateMany({ where: { id: row.id, status: "HELD" }, data: { sendAt } });
  }
}

/** How far ahead a take-over looks: the longest undo time, and a little more. */
const ADOPT_AHEAD_MS = (SEND_DELAY_MAX_SECONDS + 5) * 1000;
/**
 * The process that was live before may still take sends until the front sends
 * requests here, so held rows are looked for this often, for this long.
 */
const ADOPT_EVERY_MS = 5_000;
const ADOPT_FOR_MS = 2 * 60_000;

/**
 * Take over what another process held: each mail leaves at its own time, once
 * (the claim in flushClaimed), and can be taken back until then.
 */
export async function adoptHeldSends(now: Date = new Date()): Promise<void> {
  const soon = new Date(now.getTime() + ADOPT_AHEAD_MS);
  const [mails, chatSends] = await Promise.all([
    prisma.heldSend.findMany({
      where: { status: "HELD", sendAt: { lte: soon } },
      select: { id: true, sendAt: true },
      orderBy: { sendAt: "asc" },
      take: ADOPT_BATCH,
    }),
    db.actionOutbox.findMany({
      where: { ...heldChatSendWhere(now), nextAttemptAt: { gt: now, lte: soon } },
      select: { id: true, nextAttemptAt: true },
      take: ADOPT_BATCH,
    }) as Promise<{ id: string; nextAttemptAt: Date }[]>,
  ]);
  for (const { id, sendAt } of mails) {
    if (!timers.has(id)) scheduleTimer(id, sendAt, () => flushHeldSend(id));
  }
  for (const { id, nextAttemptAt } of chatSends) {
    if (!timers.has(id)) scheduleHeldChatSend(id, nextAttemptAt);
  }
}

let sweep: NodeJS.Timeout | null = null;
let adopting: NodeJS.Timeout | null = null;

function startAdopting(): void {
  const until = Date.now() + ADOPT_FOR_MS;
  const adopt = async () => {
    if (Date.now() >= until && adopting) {
      clearInterval(adopting);
      adopting = null;
    }
    try {
      await adoptHeldSends();
    } catch (err) {
      // The sweep still sends each one, at most SWEEP_INTERVAL_MS late.
      logDbFailure("[SEND-QUEUE] held sends not taken over", err, { level: "error" });
      captureDbFailure("[SEND-QUEUE] held sends not taken over", err, {
        tags: { scope: "email.send-queue.adopt" },
      });
    }
  };
  adopting = setInterval(newWork(adopt), ADOPT_EVERY_MS);
  adopting.unref?.();
  void newWork(adopt)();
}

/**
 * Start the queue once per process (index.ts, at boot). Restart policy: held
 * items get their undo time once more and leave then (renewHeldOnBoot), whatever
 * MAIL_V3 says now, so a send held before the flag was turned off is never
 * stranded. A slow sweep backs up the per-send timers. Both are cheap indexed reads when nothing is held.
 *
 * `keepUndoTimes` (a hand-over, handover/hand-over.ts): nobody lost their undo
 * time to a stop, so each held mail keeps it and leaves at its own time.
 */
export function startSendQueue(options: { keepUndoTimes?: boolean } = {}): void {
  if (sweep) return;
  if (options.keepUndoTimes) startAdopting();
  else {
    // If this fails, the sweep sends each at the time it already had.
    void track("held-sends-at-boot", renewHeldOnBoot())
      .catch((err) => {
        captureDbFailure("[SEND-QUEUE] undo times not renewed at boot", err, {
          tags: { scope: "email.send-queue.boot" },
        });
      })
      .then(() => {
        if (sweep) startAdopting();
      });
  }
  // Each tick is its own unit of work (work-context.ts), so a tick's writes
  // carry its own start for the data-wipe fence, never the process start's.
  sweep = setInterval(
    newWork(() => {
      // Stale rows too: a restart within STALE_SENDING_MS leaves them to the sweep.
      void track(
        "held-send-sweep",
        Promise.all([settleStaleSending(new Date()), flushDueHeldSends(), purgeKeptTexts()]),
      ).catch((err) => {
        logDbFailure("[SEND-QUEUE] sweep failed", err, { level: "error" });
      });
    }),
    SWEEP_INTERVAL_MS,
  );
  sweep.unref?.();
}

/** Stop the sweep and every pending timer (tests, shutdown). */
export function stopSendQueue(): void {
  if (sweep) clearInterval(sweep);
  sweep = null;
  if (adopting) clearInterval(adopting);
  adopting = null;
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  closeLines();
}
