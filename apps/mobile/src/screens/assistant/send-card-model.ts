/** The mail an assistant message proposes to send, and how far it got. Pure (send-card-model.test.ts). */
import type { ChatMessageWire, PendingActionWire } from "../../api/wire";
import { type ApprovalModel, approvalModel } from "./model";

/** `sending`: approved, and the server has not said how it ended. */
export type SendPhase = "pending" | "sending" | "sent" | "rejected" | "failed";

/** The mail provider can refuse a send that ran: the result then holds the refusal. */
function refused(result: string): boolean {
  try {
    const value: unknown = JSON.parse(result);
    return !!value && typeof value === "object" && ("error" in value || "unsupported" in value);
  } catch {
    return false;
  }
}

export function sendPhase(status: string, result: string | null | undefined): SendPhase {
  if (status === "PENDING") return "pending";
  if (status === "REJECTED") return "rejected";
  if (status !== "EXECUTED") return "failed";
  if (!result) return "sending";
  return refused(result) ? "failed" : "sent";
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
    return [{ model: approvalModel(action), phase: sendPhase(action.status, action.result) }];
  });
}
