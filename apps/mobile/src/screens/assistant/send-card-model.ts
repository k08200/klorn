/** The mail an assistant message proposes to send, and how far it got. Pure (send-card-model.test.ts). */
import type { InboxOption } from "@klorn/contract";
import { isApiError } from "../../api/client";
import type { ChatMessageWire, PendingActionWire } from "../../api/wire";
import { type ApprovalModel, approvalModel } from "./model";

/**
 * `sending`: approved, and the server has not said how it ended. `unknown`: it
 * may have gone out. `closed`: decided, and an older server does not say how.
 */
export type SendPhase =
  | "pending"
  | "sending"
  | "sent"
  | "failed"
  | "unknown"
  | "rejected"
  | "editedSent"
  | "expired"
  | "replaced"
  | "cancelled"
  | "closed";

const BY_OUTCOME: ReadonlyMap<string, SendPhase> = new Map([
  ["PENDING", "pending"],
  ["RUNNING", "sending"],
  ["DONE", "sent"],
  ["FAILED", "failed"],
  ["UNKNOWN", "unknown"],
  ["REJECTED", "rejected"],
  ["EDITED_SENT", "editedSent"],
  ["EXPIRED", "expired"],
  ["SUPERSEDED", "replaced"],
  ["CANCELLED", "cancelled"],
]);

/** The mail provider can refuse a send that ran: the result then holds the refusal. */
function refused(result: string): boolean {
  try {
    const value: unknown = JSON.parse(result);
    return !!value && typeof value === "object" && ("error" in value || "unsupported" in value);
  } catch {
    return false;
  }
}

export function sendPhase(action: {
  status: string;
  result?: string | null;
  outcome?: string;
}): SendPhase {
  // A send that ended FAILED may have gone out on an attempt whose answer was
  // lost. Only the provider's own refusal, stored on a send that ran, proves not.
  if (action.outcome === "FAILED" && action.status !== "EXECUTED") return "unknown";
  const known = BY_OUTCOME.get(action.outcome ?? "");
  if (known) return known;
  // An older server: say only what the status alone proves.
  if (action.status === "PENDING") return "pending";
  if (action.status === "REJECTED") return "closed";
  if (action.status !== "EXECUTED") return "unknown";
  if (!action.result) return "sending";
  return refused(action.result) ? "failed" : "sent";
}

/** How an approve call that threw ended. */
export type ApproveProblem = "changed" | "failed" | "unknown";

/**
 * Only an answer that proves nothing ran is a failure. No answer, a gateway
 * error, an unreadable one, and "already decided" (an earlier approval whose
 * answer was lost) all leave open whether it went through; for a mail, so does
 * a failed attempt, which may have been a retry.
 */
export function approveProblem(err: unknown, sendsMail: boolean): ApproveProblem {
  if (!isApiError(err)) return "unknown";
  if (err.serverCode === "DRAFT_CHANGED") return "changed";
  if (err.serverCode === "ACTION_FAILED") return sendsMail ? "unknown" : "failed";
  const refusedOutright =
    err.status >= 401 && err.status < 500 && err.status !== 408 && err.status !== 409;
  return refusedOutright ? "failed" : "unknown";
}

/** The address a mail leaves from, or null when it is not known. */
export function senderAddress(
  model: ApprovalModel,
  inboxes: readonly InboxOption[],
): string | null {
  // An older server names no account: a new mail leaves from the primary one.
  const from = model.fromInbox ?? (model.mail?.inReplyTo ? null : "primary");
  if (!from) return null;
  const inbox = inboxes.find((i) => (from === "primary" ? i.kind === "primary" : i.id === from));
  return inbox?.email ?? null;
}

/** The ids a message lists (metadata is free-form JSON). */
export function pendingActionIdsOf(metadata: ChatMessageWire["metadata"]): string[] {
  const ids = metadata?.pendingActionIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && !!id) : [];
}

export interface SendCard {
  model: ApprovalModel;
  phase: SendPhase;
}

/** In the message's order. Another tool's proposal, or an id not listed yet, has no card. */
export function sendCards(
  ids: readonly string[],
  actions: readonly PendingActionWire[],
): SendCard[] {
  const byId = new Map(actions.map((a) => [a.id, a]));
  return ids.flatMap((id) => {
    const action = byId.get(id);
    if (action?.toolName !== "send_email") return [];
    return [{ model: approvalModel(action), phase: sendPhase(action) }];
  });
}
