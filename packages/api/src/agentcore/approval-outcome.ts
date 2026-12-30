/**
 * How a PendingAction ended, as a stable code a client can act on. The row only
 * has four statuses, and REJECTED covers "the user said no", "the user edited
 * it and sent it themselves", "it expired" and "a newer draft replaced it": a
 * client that shows all of them as "nothing was sent" invites a second send.
 *
 * Read from the constants the writers store in `result` (one place for both),
 * so no client has to match English text and old rows get a code too.
 *
 * FAILED means the last attempt did not succeed. For a mail it does not prove
 * that nothing went out: before a send was at-most-once (action-outbox.ts), an
 * attempt whose answer was lost was retried and could end here too. What each code promises: packages/contract/src/approvals.ts.
 */
import { createHash } from "node:crypto";
import type { ApprovalOutcome } from "@klorn/contract";
import { SEND_OUTCOME_UNKNOWN_MESSAGE } from "../mail/providers/send-outcome-unknown.js";
import { SUPERSEDED_RESULT } from "./superseded-proposal.js";

/** `PendingAction.result` when the user sent their own edit of the draft. */
export const EDITED_SENT_RESULT = "Edited and sent by the user";
/** What older rows stored for a send whose answer was lost. Read only, never written. */
export const LEGACY_SEND_OUTCOME_UNKNOWN_RESULT =
  "Tool failed: the message may already have been sent; check Sent Items before retrying.";
const UNKNOWN_RESULTS: ReadonlySet<string | null> = new Set([
  SEND_OUTCOME_UNKNOWN_MESSAGE,
  LEGACY_SEND_OUTCOME_UNKNOWN_RESULT,
]);
/** `PendingAction.result` when a held send was cancelled before it left. */
export const CANCELLED_RESULT = "Cancelled before sending";
const EXPIRED_PREFIX = "Auto-expired after ";
/** `PendingAction.result` when nobody decided in time. */
export const expiredResult = (hours: number): string => `${EXPIRED_PREFIX}${hours}h`;

/** The provider can refuse an action that ran: the stored result is then the refusal. */
function isRefusal(result: string): boolean {
  try {
    const value: unknown = JSON.parse(result);
    return !!value && typeof value === "object" && ("error" in value || "unsupported" in value);
  } catch {
    return false;
  }
}

export function approvalOutcome(row: { status: string; result: string | null }): ApprovalOutcome {
  const { status, result } = row;
  switch (status) {
    case "PENDING":
      return "PENDING";
    case "EXECUTED":
      if (result === null) return "RUNNING";
      return isRefusal(result) ? "FAILED" : "DONE";
    case "REJECTED":
      // A user's own reason is stored as "Rejected: …", so it can equal none of these.
      if (result === EDITED_SENT_RESULT) return "EDITED_SENT";
      if (result === SUPERSEDED_RESULT) return "SUPERSEDED";
      if (result === CANCELLED_RESULT) return "CANCELLED";
      return result?.startsWith(EXPIRED_PREFIX) ? "EXPIRED" : "REJECTED";
    default:
      return UNKNOWN_RESULTS.has(result) ? "UNKNOWN" : "FAILED";
  }
}

/** Stored arguments as an object: JSONB, or a JSON string on older rows. */
function argsOf(raw: unknown): Record<string, unknown> {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The linked account the server chose for a prepared send, or null. */
export function sendInboxOf(toolArgs: unknown): string | null {
  const id = argsOf(toolArgs).from_inbox;
  return typeof id === "string" && id ? id : null;
}

/** The mail a prepared send answers, or null for a new one. */
export function replyTargetOf(toolArgs: unknown): string | null {
  const id = argsOf(toolArgs).in_reply_to_email_id;
  return typeof id === "string" && id ? id : null;
}

/**
 * The version of a prepared mail: recipient, subject, body and the mail it
 * answers and the linked account it leaves from. A client sends back the
 * version it showed; the approve route refuses when the draft is another one.
 */
export function draftVersion(toolName: string, toolArgs: unknown): string | null {
  if (toolName !== "send_email") return null;
  const args = argsOf(toolArgs);
  const text = (key: string) => (typeof args[key] === "string" ? args[key] : "");
  const inbox = text("from_inbox");
  return createHash("sha256")
    .update(
      JSON.stringify([
        text("to"),
        text("subject"),
        text("body"),
        text("in_reply_to_email_id"),
        // Only when set, so that drafts from before it keep their version.
        ...(inbox ? [inbox] : []),
      ]),
    )
    .digest("hex");
}
