/**
 * Transactional outbox for action execution (T6).
 *
 * The approve route used to execute a tool INLINE inside the HTTP request
 * with no retry: a transient blip (Gmail 503, socket reset) sent the action
 * straight to FAILED, and the user had to notice and re-click. For a human
 * that's annoying; for autonomous (AUTO) execution it silently drops the
 * action. This module is the durable substrate that fixes both and is the
 * prerequisite for turning on AUTO execution.
 *
 * Shape (the classic transactional-outbox pattern):
 *   1. enqueueAction() writes the execution intent in the SAME transaction
 *      as the PendingAction status claim — approval and "this must run"
 *      commit atomically, so a crash between them cannot drop the action.
 *   2. runOutboxAttempt() executes ONE attempt by replaying the stored
 *      toolArgs + receipt. The LLM is never here — retries replay persisted
 *      bytes, not model decisions.
 *   3. drainActionOutbox() is the worker: claim due QUEUED rows with an
 *      atomic CAS, attempt each, and on transient failure reschedule with
 *      exponential backoff (permanent failures and receipt mismatches go
 *      straight to DEAD — a dead-letter the operator can inspect).
 *
 * The deterministic floor is untouched: the worker passes the stored receipt
 * to executeToolCall, which still verifies payloadHash and refuses on
 * mismatch. Replaying can never weaken it.
 *
 * Honest scope:
 *   - A send (NEVER_REPEATED_TOOLS) is at-most-once: it is retried only when
 *     the failure proves nothing left. A lost answer, a crash between the send
 *     and the COMPLETED write, or a failed write of the outcome ends the row as
 *     DEAD with SEND_OUTCOME_UNKNOWN, shown as "may already have been sent".
 *   - Every other tool is at-least-once. The CAS claim makes execution
 *     at-most-once-PER-ATTEMPT (no concurrent double-fire), but a crash
 *     AFTER a tool succeeds and BEFORE the COMPLETED write leaves a narrow
 *     window where a retry re-runs the tool (create_event, ...).
 *     idempotencyKey is stored and threaded so a future per-tool dedup can
 *     close that window. Acceptable for the human-approve path; the per-tool
 *     dedup is the prerequisite to wire BEFORE enabling autonomous execution.
 *   - This PR does NOT enable AUTO execution. It only routes the existing
 *     human-approve path through the outbox (durability + retry). AUTO stays
 *     classify-only (CLAUDE.md doctrine), gated OFF by default behind
 *     AUTO_TIER_EXECUTION in email-action-trigger.ts; an autonomous caller
 *     would enqueue without the inline attempt and let the worker run it.
 */

import { createHash } from "node:crypto";
import { db } from "../db.js";
import type { ActionReceipt } from "../judge/attention-floor.js";
import { resolveAttentionForEmails } from "../judge/attention-resolve.js";
import { isConnectionError, isKeyLimitError } from "../llm/model-fallback.js";
import { SendOutcomeUnknownError } from "../mail/providers/send-outcome-unknown.js";
import { classifyFailure, failureFacts } from "../public-failure.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { stableStringify } from "../stable-json.js";
import { type AtSend, checkAtSend } from "../support-reply/at-send.js";
import { closeOpenItems } from "../support-reply/open-items.js";
import { SupportReplyOutdatedError } from "../support-reply/outdated-error.js";
import { stripUntrusted } from "../untrusted.js";
import { pushNotification } from "../websocket.js";
import { executeToolCall } from "./tool-executor.js";
import {
  isToolFailureCode,
  type ToolFailureCode,
  ToolUnavailableError,
  TRANSIENT_TOOL_FAILURE_CODES,
  toolFailure,
  toolFailureText,
} from "./tool-failure.js";
import { CANCELLED_LAST_ERROR, withdrawApproval } from "./withdrawn-approval.js";

export type OutboxStatus = "QUEUED" | "IN_PROGRESS" | "COMPLETED" | "DEAD";

const DEFAULT_MAX_ATTEMPTS = 5;
const BACKOFF_BASE_MS = 30_000; // 30s, then 4x each retry: 30s, 2m, 8m, 32m
const BACKOFF_FACTOR = 4;
const BACKOFF_CAP_MS = 60 * 60 * 1000; // 1h
const DRAIN_BATCH = 25;
// A row claimed (IN_PROGRESS) but never moved to a terminal state means the
// worker crashed mid-attempt. After this long it's reclaimed to QUEUED. The
// claim already incremented attempts, so a reclaim still counts toward
// maxAttempts — a tool that hard-crashes the process can't loop forever.
// Not so for NEVER_REPEATED_TOOLS: their stale rows end as "outcome unknown".
const STALE_IN_PROGRESS_MS = 5 * 60 * 1000;
// A row that ended this long ago with its proposal still "sending": the write
// to the proposal failed (settleUnreportedEnds). Looked for this far back.
const UNREPORTED_AFTER_MS = 60 * 1000;
const UNREPORTED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const UNREPORTED_SCAN = 100;

/** Tools whose repeat reaches another person: never re-run once an attempt may have acted. */
const NEVER_REPEATED_TOOLS = ["send_email"];
const neverRepeated = (toolName: string): boolean => NEVER_REPEATED_TOOLS.includes(toolName);

export interface OutboxRow {
  id: string;
  pendingActionId: string;
  userId: string;
  toolName: string;
  toolArgs: unknown;
  actionReceipt: unknown;
  idempotencyKey: string;
  status: OutboxStatus;
  attempts: number;
  maxAttempts: number;
  conversationId?: string | null;
}

/** What the end-of-run side effects read of a row. */
type ReportedRow = Pick<
  OutboxRow,
  "id" | "pendingActionId" | "userId" | "conversationId" | "toolName" | "toolArgs"
>;
type EndedRow = ReportedRow & {
  status: OutboxStatus;
  lastError: string | null;
  result: string | null;
};

/**
 * Stable identity of an action, independent of retries. Anchored on the
 * PendingAction id (one logical action) plus the tool + a content hash of
 * the args, so a re-enqueue of the same approval yields the same key.
 */
export function deriveIdempotencyKey(
  pendingActionId: string,
  toolName: string,
  toolArgs: unknown,
): string {
  const argsJson = stableStringify(toolArgs);
  return createHash("sha256").update(`${pendingActionId}\n${toolName}\n${argsJson}`).digest("hex");
}

/**
 * Whether a tool execution error is worth retrying. Transient = the call
 * could plausibly succeed on a later attempt (network, upstream 5xx, rate
 * limit). Everything else is permanent and dead-letters immediately.
 *
 * Receipt/floor errors are ALWAYS permanent: a payloadHash mismatch is a
 * tamper/staleness signal, never a blip — retrying it would be a security
 * hole, not a recovery.
 */
export function isTransientToolError(err: unknown): boolean {
  const name = err instanceof Error ? err.name : "";
  if (
    name === "FloorReceiptRequiredError" ||
    name === "ActionReceiptMismatchError" ||
    name === "ActionReceiptSchemaError" ||
    name === "ToolValidationError" ||
    name === "SupportReplyOutdatedError" ||
    // The provider may have delivered it: a retry can send twice.
    name === "SendOutcomeUnknownError"
  ) {
    return false;
  }
  // A swallowed failure tool-executor already classified: its code decides.
  if (err instanceof SwallowedToolError && err.code !== null) {
    return TRANSIENT_TOOL_FAILURE_CODES.has(err.code);
  }
  if (isConnectionError(err) || isKeyLimitError(err)) return true;
  if (TRANSIENT_TOOL_FAILURE_CODES.has(classifyFailure(err))) return true;
  const message = err instanceof Error ? err.message.toLowerCase() : "";
  if (!message) return false;
  if (/\b(502|503|504|429)\b/.test(message)) return true;
  return /timeout|timed out|temporarily|try again|econnreset|socket hang up|network|upstream/.test(
    message,
  );
}

function backoffMs(attempts: number): number {
  const raw = BACKOFF_BASE_MS * BACKOFF_FACTOR ** Math.max(0, attempts - 1);
  return Math.min(raw, BACKOFF_CAP_MS);
}

/**
 * A tool failure that came back as a result instead of a throw. Its text is
 * the tool's own (Klorn-written) or tool-failure.ts's classification, never a
 * caught error's message.
 */
class SwallowedToolError extends Error {
  constructor(
    message: string,
    readonly code: ToolFailureCode | null,
  ) {
    super(message);
    this.name = "SwallowedToolError";
  }
}

/**
 * Detect the EXACT failure shapes a tool answers without throwing: a tool's
 * own `{ error: message }`, or tool-executor's classified `{ error, code }`
 * (tool-failure.ts). Match is strict (those keys only, a known code) so a
 * tool that legitimately returns an `error` field alongside real data is NOT
 * mistaken for a failure. Returns null if the result is a normal success.
 */
function extractSwallowedToolError(result: string): SwallowedToolError | null {
  if (typeof result !== "string" || !result.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(result);
  } catch {
    return null; // not JSON — a normal string result
  }
  if (!parsed || typeof parsed !== "object") return null;
  const fields = parsed as Record<string, unknown>;
  const keys = Object.keys(fields);
  if (typeof fields.error !== "string" || fields.error.length === 0) return null;
  if (keys.length === 1) return new SwallowedToolError(fields.error, null);
  if (keys.length === 2 && isToolFailureCode(fields.code)) {
    return new SwallowedToolError(fields.error, fields.code);
  }
  return null;
}

/** What a failed attempt stores and shows: `shown` to the user, `stored` in lastError. */
interface OutboxFailure {
  readonly shown: string;
  readonly stored: string;
  readonly code: ToolFailureCode | null;
}

/**
 * A failed attempt in words that are safe to store and show: the swallowed
 * result's own text, or a thrown error's classification plus facts. Never a
 * thrown error's message — it lands in lastError, PendingAction.result, the
 * chat message, the feedback row and the approve route's answer, and a
 * Prisma or provider message can quote other rows or the mail.
 */
function outboxFailure(err: unknown): OutboxFailure {
  if (err instanceof SwallowedToolError) {
    const shown = stripUntrusted(err.message);
    return { shown, stored: err.code === null ? shown : `${err.code}: ${shown}`, code: err.code };
  }
  const { error, code } = toolFailure(err);
  const klornWritten =
    code === "INVALID_ARGUMENT" || code === "ACTION_REFUSED" || code === "SEND_OUTCOME_UNKNOWN";
  return {
    shown: error,
    stored: klornWritten ? `${code}: ${error}` : `${code} (${failureFacts(err)})`,
    code,
  };
}

/** The failure a DEAD row stored, read back from its `lastError` (formatOutboxError, outboxFailure). */
function storedFailure(lastError: string | null | undefined): OutboxFailure {
  const stored = (lastError ?? "").replace(/^\[[a-z-]+\] attempt \d+\/\d+: /, "");
  const [, code, sentence] = /^([A-Z_]+)(?:: ([\s\S]+)| \(.*\))$/.exec(stored) ?? [];
  if (isToolFailureCode(code)) {
    return { shown: sentence ?? toolFailureText(code), stored, code };
  }
  return { shown: stored || toolFailureText("INTERNAL_ERROR"), stored, code: null };
}

interface OutboxRowInput {
  pendingActionId: string;
  userId: string;
  conversationId?: string | null;
  toolName: string;
  toolArgs: unknown;
  actionReceipt: ActionReceipt | null;
  maxAttempts?: number;
  /**
   * Not before this time (undo send, mail/send-queue.ts): a held send_email is
   * written with the end of its hold and run then. Absent = due at once.
   */
  nextAttemptAt?: Date;
}

/**
 * Insert the outbox row for an approved action. Call INSIDE the same
 * transaction (`tx`) that claims the PendingAction, so intent and claim
 * commit atomically. The caller's CAS (PENDING→EXECUTED returning count 0)
 * prevents a second concurrent approve from ever reaching this — and the
 * UNIQUE(pendingActionId) constraint is the backstop if it somehow did
 * (the txn would roll back rather than double-enqueue).
 */
export async function enqueueAction(
  tx: { actionOutbox: { create: (a: unknown) => Promise<unknown> } },
  input: OutboxRowInput,
): Promise<void> {
  await tx.actionOutbox.create({
    data: {
      pendingActionId: input.pendingActionId,
      userId: input.userId,
      conversationId: input.conversationId ?? undefined,
      toolName: input.toolName,
      toolArgs: input.toolArgs as object,
      actionReceipt: (input.actionReceipt as object | null) ?? undefined,
      idempotencyKey: deriveIdempotencyKey(input.pendingActionId, input.toolName, input.toolArgs),
      status: "QUEUED",
      maxAttempts: input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      ...(input.nextAttemptAt ? { nextAttemptAt: input.nextAttemptAt } : {}),
    },
  });
}

export type AttemptOutcome =
  | { kind: "completed"; result: string }
  | { kind: "retry"; error: string; nextAttemptAt: Date }
  | { kind: "dead"; error: string; code?: "SEND_OUTCOME_UNKNOWN" }
  | { kind: "lost" }; // another worker/the inline path already claimed it

/**
 * Claim a row and run one attempt. The CAS claim (QUEUED → IN_PROGRESS) is
 * the single gate that makes execution at-most-once-per-attempt across the
 * inline fast-path AND the background worker: whoever flips QUEUED first
 * runs it; the loser gets {kind:"lost"}. This is the ONLY public way to
 * execute a row.
 */
export async function claimAndRunOutboxRow(
  row: OutboxRow,
  now: Date = new Date(),
): Promise<AttemptOutcome> {
  // attemptNo is computed ONCE here (1-based) and threaded through, so the
  // claim CAS and the terminal write agree on the same number without
  // re-reading row.attempts after the claim.
  const attemptNo = row.attempts + 1;
  const claim = await db.actionOutbox.updateMany({
    where: { id: row.id, status: "QUEUED" },
    data: { status: "IN_PROGRESS", attempts: attemptNo },
  });
  if (claim.count === 0) return { kind: "lost" };
  return runOutboxAttempt(row, attemptNo, now);
}

export type OutboxFailureCategory = "transient" | "transient-exhausted" | "permanent";

/**
 * Structured `lastError` for an outbox row, so an operator reading a DEAD or
 * QUEUED row sees WHY it failed and HOW far it got — not just a bare message
 * fragment. "transient" = will retry; "transient-exhausted" = retryable but out
 * of attempts; "permanent" = not retryable.
 */
export function formatOutboxError(props: {
  category: OutboxFailureCategory;
  attemptNo: number;
  maxAttempts: number;
  message: string;
}): string {
  return `[${props.category}] attempt ${props.attemptNo}/${props.maxAttempts}: ${props.message}`;
}

/**
 * Execute ONE attempt of an already-claimed row and persist its outcome.
 * `attemptNo` (1-based) is THIS attempt's number, matching what the claim
 * CAS wrote. On transient failure: reschedule with backoff, or DEAD if this
 * was the last allowed attempt. On permanent failure: DEAD immediately.
 * Throws only when the outcome itself cannot be written.
 */
async function runOutboxAttempt(
  row: OutboxRow,
  attemptNo: number,
  now: Date,
): Promise<AttemptOutcome> {
  let result: string;
  let supportReply: SupportReply | null = null;
  try {
    const receipt = (row.actionReceipt as ActionReceipt | null) ?? null;
    const args = (
      typeof row.toolArgs === "string" ? JSON.parse(row.toolArgs) : row.toolArgs
    ) as Record<string, unknown>;
    // A tool result can carry <untrusted_content> wrappers (they protect the model
    // that reads it). The result is stored and shown as text to the user, so the
    // tags come off here, once, for every sink: ActionOutbox.result,
    // PendingAction.result and the response to the approve route.
    // The approved action this row replays: the executor checks the approval
    // itself before a calendar change (tool-executor.ts, APPROVAL_REQUIRED_TOOLS).
    supportReply = await maySendSupportReply(row, args);
    result = stripUntrusted(
      await executeToolCall(row.userId, row.toolName, args, receipt, {
        approvedActionId: row.pendingActionId,
        ...(supportReply ? { threadReply: true, closesMatter: supportReply.closesMatter } : {}),
      }),
    );

    // tool-executor swallows non-floor tool failures and returns them as a
    // `{"error":"..."}` string instead of throwing (tool-executor.ts). If the
    // outbox treated that as success, a create_event that hit a 503 would be
    // recorded COMPLETED and never retried — a hollow durability promise. So
    // surface that shape as a failure and run it through the same classifier
    // (transient → retry, anything else → dead). Floor actions still throw,
    // so this only catches the non-floor swallowed case.
    const toolError = extractSwallowedToolError(result);
    if (toolError) throw toolError;
  } catch (err) {
    return recordFailedAttempt(row, attemptNo, now, err);
  }

  const recordCompleted = () =>
    db.actionOutbox.update({
      where: { id: row.id },
      data: {
        status: "COMPLETED",
        attempts: attemptNo,
        result,
        lastError: null,
        completedAt: now,
      },
    });
  try {
    await recordCompleted();
  } catch (err) {
    if (!neverRepeated(row.toolName)) return recordFailedAttempt(row, attemptNo, now, err);
    // The mail is out: write that again, never send again. If this fails too the
    // row stays IN_PROGRESS and settleStaleSends ends it as "outcome unknown".
    try {
      await recordCompleted();
    } catch {
      captureDbFailure("[OUTBOX] sent, but not recorded", err, {
        tags: { scope: "action-outbox.sent-not-recorded" },
        extra: { rowId: row.id },
      });
      return { kind: "completed", result };
    }
  }
  await onOutboxCompleted(row, result);
  if (supportReply) await closeAnswered(row, supportReply);
  return { kind: "completed", result };
}

/** The matter on Home follows the reply that went out. The mail is sent: nothing here fails it. */
async function closeAnswered(row: OutboxRow, sent: SupportReply): Promise<void> {
  try {
    if (sent.closesMatter) await closeOpenItems(row.userId, sent.email, "done");
    // The owner may have written anything: its own mail is answered, and Home reads the rest from it.
    else await resolveAttentionForEmails(row.userId, [sent.email.id]);
  } catch (err) {
    logDbFailure("[OUTBOX] support reply sent, item not resolved", err, { ids: { rowId: row.id } });
  }
}

type SupportReply = Extract<AtSend, { kind: "current" }>;

/**
 * A reply that support-reply/ laid ready goes out only while its mail is still the last word of the
 * conversation: looked at now, because the approval may lie a hold or a retry back. Null for
 * every other action (no query). Throws before anything is sent.
 */
async function maySendSupportReply(
  row: OutboxRow,
  args: Record<string, unknown>,
): Promise<SupportReply | null> {
  if (row.toolName !== "send_email") return null;
  const check = await checkAtSend(row.userId, row.pendingActionId, args);
  if (check.kind === "outdated") throw new SupportReplyOutdatedError();
  if (check.kind === "unknown") {
    throw new ToolUnavailableError(
      "Not sent yet: Gmail is temporarily not answering. Klorn will try again.",
    );
  }
  return check.kind === "current" ? check : null;
}

/** Persist a failed attempt: back to QUEUED with backoff, or DEAD. */
async function recordFailedAttempt(
  row: OutboxRow,
  attemptNo: number,
  now: Date,
  err: unknown,
): Promise<AttemptOutcome> {
  // Stored and shown as text, like a result: a classification, never the
  // thrown text (outboxFailure).
  const failure = outboxFailure(err);
  const transient = isTransientToolError(err);
  const canRetry = transient && attemptNo < row.maxAttempts;

  if (canRetry) {
    const nextAttemptAt = new Date(now.getTime() + backoffMs(attemptNo));
    await db.actionOutbox.update({
      where: { id: row.id },
      data: {
        status: "QUEUED",
        attempts: attemptNo,
        lastError: formatOutboxError({
          category: "transient",
          attemptNo,
          maxAttempts: row.maxAttempts,
          message: failure.stored,
        }),
        nextAttemptAt,
      },
    });
    return { kind: "retry", error: failure.shown, nextAttemptAt };
  }

  await db.actionOutbox.update({
    where: { id: row.id },
    data: {
      status: "DEAD",
      attempts: attemptNo,
      lastError: formatOutboxError({
        category: transient ? "transient-exhausted" : "permanent",
        attemptNo,
        maxAttempts: row.maxAttempts,
        message: failure.stored,
      }),
      completedAt: now,
    },
  });
  await onOutboxDead(row, failure);
  return failure.code === "SEND_OUTCOME_UNKNOWN"
    ? { kind: "dead", error: failure.shown, code: failure.code }
    : { kind: "dead", error: failure.shown };
}

/**
 * Sends orphaned IN_PROGRESS by a crashed worker: the mail may have left just
 * before the crash, so each ends DEAD as "outcome unknown" and is never re-run.
 * Returns how many this call settled.
 */
async function settleStaleSends(staleCutoff: Date, now: Date): Promise<number> {
  const stale = {
    status: "IN_PROGRESS" as const,
    updatedAt: { lte: staleCutoff },
    toolName: { in: NEVER_REPEATED_TOOLS },
  };
  const rows = (await db.actionOutbox.findMany({
    where: stale,
    take: DRAIN_BATCH,
  })) as OutboxRow[];
  const failure = outboxFailure(new SendOutcomeUnknownError());
  let settled = 0;
  for (const row of rows) {
    const claim = await db.actionOutbox.updateMany({
      where: { ...stale, id: row.id },
      data: {
        status: "DEAD",
        lastError: formatOutboxError({
          category: "permanent",
          attemptNo: row.attempts,
          maxAttempts: row.maxAttempts,
          message: failure.stored,
        }),
        completedAt: now,
      },
    });
    if (claim.count === 0) continue;
    await onOutboxDead(row, failure);
    settled += 1;
  }
  return settled;
}

/**
 * Rows that ended while the write to their proposal failed: without this the
 * proposal reads "sending" for ever. The end is in the row, so nothing re-runs.
 * Runs every drain, so it asks for ids first: the only proposals it normally
 * finds are the few still running, and no outbox row is read for those.
 */
async function settleUnreportedEnds(now: Date): Promise<void> {
  const settledBefore = new Date(now.getTime() - UNREPORTED_AFTER_MS);
  const waiting = (await db.pendingAction.findMany({
    where: {
      status: "EXECUTED",
      result: null,
      updatedAt: { gte: new Date(now.getTime() - UNREPORTED_WINDOW_MS), lte: settledBefore },
    },
    select: { id: true },
    orderBy: { updatedAt: "desc" },
    take: UNREPORTED_SCAN,
  })) as Array<{ id: string }>;
  if (waiting.length === 0) return;
  const ended = (await db.actionOutbox.findMany({
    where: {
      pendingActionId: { in: waiting.map((p) => p.id) },
      status: { in: ["DEAD", "COMPLETED"] },
      updatedAt: { lte: settledBefore },
    },
    // What the two endings below read; toolArgs names the recipient for the learner.
    select: {
      id: true,
      pendingActionId: true,
      userId: true,
      conversationId: true,
      toolName: true,
      toolArgs: true,
      status: true,
      lastError: true,
      result: true,
    },
    take: DRAIN_BATCH,
  })) as EndedRow[];
  for (const row of ended) {
    if (row.status === "COMPLETED") await onOutboxCompleted(row, row.result ?? "");
    else if (row.lastError === CANCELLED_LAST_ERROR)
      await withdrawApproval(row.pendingActionId, row.userId);
    else await onOutboxDead(row, storedFailure(row.lastError));
  }
}

/**
 * Drain due outbox rows. Each row is claimed with an atomic CAS
 * (QUEUED → IN_PROGRESS, attempts incremented) so that concurrent workers —
 * or the inline fast-path racing the worker — can never execute the same row
 * twice. Runs under the scheduler's cross-worker lock already, so this is
 * belt-and-suspenders. Returns counts for observability.
 */
export async function drainActionOutbox(now: Date = new Date()): Promise<{
  completed: number;
  retried: number;
  dead: number;
  claimed: number;
  reclaimed: number;
}> {
  // Reclaim rows orphaned IN_PROGRESS by a crashed worker so they aren't
  // stranded. Reset to QUEUED (eligible now); attempts already counted.
  const staleCutoff = new Date(now.getTime() - STALE_IN_PROGRESS_MS);
  const settledSends = await settleStaleSends(staleCutoff, now);
  // Never in the way of the queue itself.
  await settleUnreportedEnds(now).catch((err) =>
    captureDbFailure("[OUTBOX] settling unreported rows failed", err, {
      tags: { scope: "action-outbox.unreported" },
    }),
  );
  const reclaim = await db.actionOutbox.updateMany({
    where: {
      status: "IN_PROGRESS",
      updatedAt: { lte: staleCutoff },
      toolName: { notIn: NEVER_REPEATED_TOOLS },
    },
    data: { status: "QUEUED", nextAttemptAt: now },
  });

  const due = (await db.actionOutbox.findMany({
    where: { status: "QUEUED", nextAttemptAt: { lte: now } },
    orderBy: { nextAttemptAt: "asc" },
    take: DRAIN_BATCH,
  })) as OutboxRow[];

  let completed = 0;
  let retried = 0;
  let dead = settledSends;
  let claimed = 0;

  for (const row of due) {
    try {
      const outcome = await claimAndRunOutboxRow(row, now);
      if (outcome.kind === "lost") continue; // raced with the inline path / another worker
      claimed++;
      if (outcome.kind === "completed") completed++;
      else if (outcome.kind === "retry") retried++;
      else dead++;
    } catch (err) {
      // claimAndRunOutboxRow swallows tool errors, so reaching here means an
      // infra failure (DB write). Reset to QUEUED with backoff so the row
      // isn't stranded IN_PROGRESS forever. row.attempts is the pre-claim
      // snapshot, so row.attempts+1 is the attempt that just ran — its
      // attempts counter was already advanced by the claim CAS, so this can't
      // loop past maxAttempts.
      captureDbFailure("[OUTBOX] drain row failed", err, {
        tags: { scope: "action-outbox.drain" },
        extra: { rowId: row.id },
      });
      // A send may already have left: its row stays IN_PROGRESS until
      // settleStaleSends ends it, or QUEUED if the claim itself failed.
      if (neverRepeated(row.toolName)) continue;
      await db.actionOutbox
        .update({
          where: { id: row.id },
          data: {
            status: "QUEUED",
            nextAttemptAt: new Date(now.getTime() + backoffMs(row.attempts + 1)),
          },
        })
        .catch((err) =>
          logDbFailure("[OUTBOX] reset-to-QUEUED after infra failure also failed", err, {
            ids: { rowId: row.id },
          }),
        );
    }
  }

  return { completed, retried, dead, claimed, reclaimed: reclaim.count ?? 0 };
}

// ── Completion side-effects (shared by inline fast-path and worker) ─────────
// Execution can complete in the request (fast path) or minutes later in the
// worker; either way the PendingAction writeback + chat message + realtime
// nudge must happen exactly once, here.

async function onOutboxCompleted(row: ReportedRow, result: string): Promise<void> {
  try {
    await db.pendingAction.update({ where: { id: row.pendingActionId }, data: { result } });
    const conversationId = await conversationIdFor(row);
    if (conversationId) {
      await db.message.create({
        data: {
          conversationId,
          role: "ASSISTANT",
          content: `${row.toolName.replace(/_/g, " ")} completed.`,
          metadata: { source: "agent", actionResult: true },
        },
      });
    }
    pushNotification(row.userId, {
      id: "action-executed",
      type: "system",
      title: "conversations-updated",
      message: "",
      createdAt: new Date().toISOString(),
    });
    import("../learning/pattern-learner.js")
      .then(({ learnFromApproval }) =>
        learnFromApproval(row.userId, row.toolName, asRecord(row.toolArgs)),
      )
      .catch((err) => {
        logDbFailure("[OUTBOX] learnFromApproval failed", err, {
          ids: { rowId: row.id, toolName: row.toolName },
        });
        captureDbFailure("[OUTBOX] learnFromApproval failed", err, {
          tags: { scope: "action-outbox.learn" },
          extra: { rowId: row.id },
        });
      });
    // APPROVED feedback fires on successful execution (mutually exclusive
    // with the FAILED signal in onOutboxDead), matching the pre-outbox
    // coupling — so a transient-failed-then-retried action records exactly
    // one terminal signal, not a conflicting APPROVED+FAILED pair.
    const { recordFeedback, recipientFromToolArgs } = await import("../learning/feedback.js");
    await recordFeedback({
      userId: row.userId,
      source: "PENDING_ACTION",
      sourceId: row.pendingActionId,
      signal: "APPROVED",
      toolName: row.toolName,
      recipient: recipientFromToolArgs(row.toolArgs),
      threadId: (await conversationIdFor(row)) ?? row.pendingActionId,
    });
  } catch (err) {
    logDbFailure("[OUTBOX] onOutboxCompleted side-effects failed", err, {
      level: "error",
      ids: { rowId: row.id },
    });
    captureDbFailure("[OUTBOX] onOutboxCompleted side-effects failed", err, {
      tags: { scope: "action-outbox.completed" },
      extra: { rowId: row.id },
    });
  }
}

async function onOutboxDead(row: ReportedRow, failure: OutboxFailure): Promise<void> {
  const error = failure.shown;
  // The mail may be out: the user reads that sentence alone, never "failed",
  // and the learner gets no FAILED signal for it.
  const unknown = failure.code === "SEND_OUTCOME_UNKNOWN";
  try {
    await db.pendingAction.update({
      where: { id: row.pendingActionId },
      data: { status: "FAILED", result: error },
    });
    const { upsertAttentionForPendingAction } = await import("../judge/attention-mirror.js");
    const pa = (await db.pendingAction.findUnique({ where: { id: row.pendingActionId } })) as {
      id: string;
      userId: string;
      toolName: string;
      status: string;
      reasoning: string | null;
    } | null;
    if (pa) await upsertAttentionForPendingAction(pa);
    const conversationId = await conversationIdFor(row);
    if (conversationId) {
      await db.message.create({
        data: {
          conversationId,
          role: "ASSISTANT",
          content: unknown ? error : `Execution failed: ${error}`,
          metadata: { source: "agent", actionFailed: true },
        },
      });
    }
    if (!unknown) {
      const { recordFeedback, recipientFromToolArgs } = await import("../learning/feedback.js");
      await recordFeedback({
        userId: row.userId,
        source: "PENDING_ACTION",
        sourceId: row.pendingActionId,
        signal: "FAILED",
        toolName: row.toolName,
        recipient: recipientFromToolArgs(row.toolArgs),
        threadId: conversationId ?? row.pendingActionId,
        evidence: error,
      });
    }
    pushNotification(row.userId, {
      id: "action-failed",
      type: "system",
      title: "conversations-updated",
      message: "",
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    logDbFailure("[OUTBOX] onOutboxDead side-effects failed", err, {
      level: "error",
      ids: { rowId: row.id },
    });
    captureDbFailure("[OUTBOX] onOutboxDead side-effects failed", err, {
      tags: { scope: "action-outbox.dead" },
      extra: { rowId: row.id },
    });
  }
}

async function conversationIdFor(row: ReportedRow): Promise<string | null> {
  if (row.conversationId) return row.conversationId;
  const pa = (await db.pendingAction.findUnique({
    where: { id: row.pendingActionId },
    select: { conversationId: true },
  })) as { conversationId: string } | null;
  return pa?.conversationId ?? null;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}
