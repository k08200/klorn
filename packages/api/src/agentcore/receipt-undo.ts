/**
 * Receipt undo (routes/receipt.ts, POST /api/inbox/receipt/undo/:pendingActionId):
 * take back an action Klorn ran for the user, right away. The Undo click is the
 * user's own consent, so there is no second approval (mail/mail-action-undo.ts is
 * the model).
 *
 * Only an action with a dedicated inverse is offered:
 *   - mark_read    → the same mail goes back to unread, in its own account, and
 *                    only when the forward call recorded it was unread before
 *                    (`wasUnread`, tool-executor.ts); a mail already read is left;
 *   - create_event → the event Klorn created is deleted. Its Google id comes from
 *                    the executor's own result (ActionOutbox.result), never from
 *                    a request, so no other event can be named.
 * Everything else answers not undoable and the receipt does not offer it: a sent
 * mail, a deleted event, a memory or skill write (an upsert, whose earlier value
 * is not kept), a read. A reversal is its own code here; nothing strips a prefix
 * and re-dispatches a tool, so this free path can never re-run a paid action.
 *
 * An action counts only once it really ran: its outbox row is COMPLETED and the
 * result says success. One reversal per action: the row is claimed
 * (undoClaimedAt) before anything runs, a claim older than STALE_CLAIM_MS (a run
 * that died) can be taken again, undoneAt marks it done, and a second click
 * answers already_undone without running anything.
 *
 * The mail and calendar providers are loaded only when an inverse runs, so
 * reading the receipt (routes/receipt.ts imports this module) never pulls them in.
 */

import { prisma } from "../db.js";
import { findUserEmail, parseEmailIdArg } from "../mail/email-lookup.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";

export type ReceiptUndoState = "available" | "undone" | "unavailable";

export type ReceiptUndoOutcome =
  | "undone"
  | "already_undone"
  | "not_found"
  | "not_undoable"
  | "running"
  | "failed";

/** A claim this old belongs to a run that died; another click may take it. */
export const STALE_CLAIM_MS = 2 * 60_000;

/** Longest Google event id accepted from a stored result (Google's are far shorter). */
const MAX_EVENT_ID_LENGTH = 1024;

/** What the receipt knows about one executed action. */
export interface UndoFacts {
  toolName: string;
  toolArgs: unknown;
  undoneAt: Date | null;
  outbox: { status: string; result: string | null } | null;
}

type Inverse = { tool: "mark_read"; emailId: string } | { tool: "create_event"; eventId: string };

/** The only tools with a dedicated inverse. Anything else is never offered Undo. */
const REVERSIBLE_TOOLS: ReadonlySet<string> = new Set<Inverse["tool"]>([
  "mark_read",
  "create_event",
]);

function asObject(raw: unknown): Record<string, unknown> | null {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** The reversal for an action that really ran, or null when there is none. */
function inverseFor(facts: UndoFacts): Inverse | null {
  if (!REVERSIBLE_TOOLS.has(facts.toolName)) return null;
  if (facts.outbox?.status !== "COMPLETED") return null;
  const result = asObject(facts.outbox.result);
  if (result?.success !== true) return null;
  if (facts.toolName === "mark_read") {
    // A mail that was already read (or one from before this was recorded) is
    // not ours to mark unread.
    if (result.wasUnread !== true) return null;
    const emailId = parseEmailIdArg(asObject(facts.toolArgs)?.email_id);
    return emailId ? { tool: "mark_read", emailId } : null;
  }
  if (facts.toolName === "create_event") {
    const eventId = result.eventId;
    return typeof eventId === "string" &&
      eventId.length > 0 &&
      eventId.length <= MAX_EVENT_ID_LENGTH
      ? { tool: "create_event", eventId }
      : null;
  }
  return null;
}

/** Whether the receipt offers Undo for this action. Pure. */
export function receiptUndoState(facts: UndoFacts): ReceiptUndoState {
  if (facts.undoneAt) return "undone";
  return inverseFor(facts) ? "available" : "unavailable";
}

/**
 * How a reversal went: "unsupported" = the provider has no such action now (a
 * flag turned off since), which no retry will fix.
 */
type InverseResult = "done" | "failed" | "unsupported";

/** mark_read, taken back: unread at the provider, then in Klorn. */
async function markUnreadAgain(userId: string, emailId: string): Promise<InverseResult> {
  const row = await findUserEmail(userId, emailId, {
    id: true,
    gmailId: true,
    linkedInboxAccountId: true,
  });
  // The same account and provider id the forward call used (tool-executor.ts).
  const { mailActionsFor } = await import("../mail/providers/dispatch.js");
  const actions = await mailActionsFor(userId, row?.linkedInboxAccountId ?? null);
  const result = await actions.toggleRead(
    userId,
    row?.gmailId ?? emailId,
    false,
    row?.linkedInboxAccountId ?? null,
  );
  if ("unsupported" in result) return "unsupported";
  if (!("success" in result) || result.success !== true) return "failed";
  if (row) {
    await prisma.emailMessage.updateMany({
      where: { id: row.id, userId },
      data: { isRead: false },
    });
  }
  return "done";
}

/** create_event, taken back: the event leaves Google, then Klorn. */
async function removeCreatedEvent(userId: string, eventId: string): Promise<InverseResult> {
  const [{ deleteEvent }, { isGoogleNotFoundError }, { deleteAttentionForCalendarEvents }] =
    await Promise.all([
      import("../pim/calendar.js"),
      import("../mail/gmail.js"),
      import("../judge/attention-mirror.js"),
    ]);
  try {
    const result = await deleteEvent(userId, eventId);
    if ("error" in result) return "failed";
  } catch (err) {
    // Already deleted at Google (404/410): nothing is left to take back there.
    if (!isGoogleNotFoundError(err)) throw err;
  }
  // The primary calendar's row only: a linked calendar's row is a read-only mirror.
  const rows = await prisma.calendarEvent.findMany({
    where: { userId, googleId: eventId, sourceAccountId: null },
    select: { id: true },
  });
  const ids = rows.map((r) => r.id);
  if (ids.length > 0) {
    await prisma.calendarEvent.deleteMany({ where: { userId, id: { in: ids } } });
    await deleteAttentionForCalendarEvents(ids, userId);
  }
  return "done";
}

function runInverse(userId: string, inverse: Inverse): Promise<InverseResult> {
  return inverse.tool === "mark_read"
    ? markUnreadAgain(userId, inverse.emailId)
    : removeCreatedEvent(userId, inverse.eventId);
}

/**
 * Claim the row for this undo. `updatedAt` is written back unchanged: the receipt
 * dates an action by it, and an undo must not move it to the undo's time.
 */
async function claimUndo(userId: string, id: string, updatedAt: Date, now: Date): Promise<boolean> {
  const { count } = await prisma.pendingAction.updateMany({
    where: {
      id,
      userId,
      status: "EXECUTED",
      undoneAt: null,
      OR: [
        { undoClaimedAt: null },
        { undoClaimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
      ],
    },
    data: { undoClaimedAt: now, updatedAt },
  });
  return count === 1;
}

/** Mark it undone, or give the claim back so a retry can run now. */
async function settleUndo(
  userId: string,
  id: string,
  updatedAt: Date,
  claimedAt: Date,
  undone: boolean,
): Promise<void> {
  try {
    await prisma.pendingAction.updateMany({
      where: { id, userId, undoClaimedAt: claimedAt },
      data: undone
        ? { undoneAt: claimedAt, undoClaimedAt: null, updatedAt }
        : { undoClaimedAt: null, updatedAt },
    });
  } catch (err) {
    // The reversal itself stands; a stale claim lets a later click finish the
    // bookkeeping, and running either inverse twice changes nothing more.
    captureDbFailure("[RECEIPT-UNDO] could not record the undo", err, {
      tags: { scope: "receipt-undo.settle" },
      extra: { userId, pendingActionId: id },
    });
  }
}

export async function undoReceiptAction(
  userId: string,
  pendingActionId: string,
  now: Date = new Date(),
): Promise<ReceiptUndoOutcome> {
  const row = await prisma.pendingAction.findFirst({
    where: { id: pendingActionId, userId, status: "EXECUTED" },
    select: { toolName: true, toolArgs: true, undoneAt: true, updatedAt: true },
  });
  if (!row) return "not_found";
  if (row.undoneAt) return "already_undone";
  // No inverse at all (a send, an old undo_ proposal): answered before any more reads.
  if (!REVERSIBLE_TOOLS.has(row.toolName)) return "not_undoable";
  const outbox = await prisma.actionOutbox.findFirst({
    where: { pendingActionId, userId },
    select: { status: true, result: true },
  });
  const inverse = inverseFor({ ...row, outbox });
  if (!inverse) return "not_undoable";

  if (!(await claimUndo(userId, pendingActionId, row.updatedAt, now))) {
    const after = await prisma.pendingAction.findFirst({
      where: { id: pendingActionId, userId },
      select: { undoneAt: true },
    });
    return after?.undoneAt ? "already_undone" : "running";
  }

  let ran: InverseResult = "failed";
  try {
    ran = await runInverse(userId, inverse);
  } catch (err) {
    logDbFailure("[RECEIPT-UNDO] reversal failed", err, {
      level: "error",
      ids: { userId, pendingActionId },
    });
    captureDbFailure("[RECEIPT-UNDO] reversal failed", err, {
      tags: { scope: "receipt-undo.run" },
      extra: { userId, pendingActionId, tool: inverse.tool },
    });
  }
  await settleUndo(userId, pendingActionId, row.updatedAt, now, ran === "done");
  if (ran === "unsupported") return "not_undoable";
  return ran === "done" ? "undone" : "failed";
}
