/**
 * How a PendingAction ended, as a stable code a client can act on. The row only
 * has four statuses, and REJECTED covers "the user said no", "the user edited
 * it and sent it themselves", "it expired" and "a newer draft replaced it": a
 * client that shows all of them as "nothing was sent" invites a second send.
 *
 * Read from the constants the writers store in `result` (one place for both),
 * so no client has to match English text and old rows get a code too.
 */
import { createHash } from "node:crypto";
import { SUPERSEDED_RESULT } from "./superseded-proposal.js";
import { SEND_OUTCOME_UNKNOWN_TEXT } from "./tool-failure.js";

/** `PendingAction.result` when the user sent their own edit of the draft. */
export const EDITED_SENT_RESULT = "Edited and sent by the user";
/** `PendingAction.result` when a held send was cancelled before it left. */
export const CANCELLED_RESULT = "Cancelled before sending";
const EXPIRED_PREFIX = "Auto-expired after ";
/** `PendingAction.result` when nobody decided in time. */
export const expiredResult = (hours: number): string => `${EXPIRED_PREFIX}${hours}h`;

export type ApprovalOutcome =
  /** Waiting for the user. */
  | "PENDING"
  /** Approved; held, running or waiting for a retry. */
  | "RUNNING"
  | "DONE"
  /** It did not happen. */
  | "FAILED"
  /** A send whose answer was lost: it may have gone out. */
  | "UNKNOWN"
  | "REJECTED"
  /** The user changed the draft and sent it themselves: a mail did go out. */
  | "EDITED_SENT"
  | "EXPIRED"
  /** A newer draft took its place. */
  | "SUPERSEDED"
  | "CANCELLED";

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
      return result === SEND_OUTCOME_UNKNOWN_TEXT ? "UNKNOWN" : "FAILED";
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

/** The mail a prepared send answers, or null for a new one. */
export function replyTargetOf(toolArgs: unknown): string | null {
  const id = argsOf(toolArgs).in_reply_to_email_id;
  return typeof id === "string" && id ? id : null;
}

/**
 * The version of a prepared mail: recipient, subject, body and the mail it
 * answers (which decides the account it leaves from). A client sends back the
 * version it showed; the approve route refuses when the draft is another one.
 */
export function draftVersion(toolName: string, toolArgs: unknown): string | null {
  if (toolName !== "send_email") return null;
  const args = argsOf(toolArgs);
  const text = (key: string) => (typeof args[key] === "string" ? args[key] : "");
  return createHash("sha256")
    .update(
      JSON.stringify([text("to"), text("subject"), text("body"), text("in_reply_to_email_id")]),
    )
    .digest("hex");
}
