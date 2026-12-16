/**
 * The deterministic floor for calendar invitations (`send_invites`, calendar
 * redesign Phase 0, decision Q5): an event written with attendees and
 * invitations on makes Google email other people from the user's account — a
 * real-world action no click in Klorn takes back, like a send.
 *
 * Same shape as the manual send floor (mail/send-receipt.ts): the user's Save is
 * the approval and the request carries the approved bytes, so the receipt is
 * minted from the request, written durably BEFORE the provider call (no
 * invitation exists without one), and the payload handed to the provider is
 * verified against it right before the call. Stored in SendReceipt (route
 * "calendar-invite", action "send_invites", inbox = the calendar account) — no
 * schema change: those columns are free text.
 */

import type { InviteReceiptWire } from "@klorn/contract";
import { prisma } from "../db.js";
import {
  type ActionReceipt,
  mintReceipt,
  sendInvitesPayloadHash,
  verifyReceipt,
} from "../judge/attention-floor.js";
import { type SendReceiptOutcome, settleSendReceipt } from "../mail/send-receipt.js";

export type InvitePayload = Parameters<typeof sendInvitesPayloadHash>[0];

export interface InviteReceiptHandle {
  id: string;
  receipt: ActionReceipt;
}

/** The 503 a route answers when the receipt cannot be written (nothing was written or sent). */
export const INVITE_RECEIPT_UNAVAILABLE_MESSAGE =
  "Could not record the invitation receipt, so nothing was sent. Please try again.";

/**
 * Mint and persist the receipt for invitations about to go out. Throws when the
 * write fails; the caller then refuses the whole write.
 */
export async function recordInviteReceipt(input: {
  userId: string;
  payload: InvitePayload;
  /** "primary" or the calendar account id the invitations leave from. */
  account: string;
  emailId?: string | null;
}): Promise<InviteReceiptHandle> {
  const payloadHash = sendInvitesPayloadHash(input.payload);
  const receipt = mintReceipt({
    action: "send_invites",
    // Metadata only (verifyReceipt checks payloadHash): a user's Save, not a
    // classifier decision.
    inputHash: "",
    payloadHash,
    // Audit identity: the invitee list as hashed (never logged elsewhere).
    target: [...new Set(input.payload.attendees.map((a) => a.trim().toLowerCase()))]
      .sort()
      .join(","),
    approvedAt: new Date(),
    approvedBy: input.userId,
  });
  const row = await prisma.sendReceipt.create({
    data: {
      userId: input.userId,
      route: "calendar-invite",
      action: receipt.action,
      payloadHash,
      receipt: receipt as unknown as object,
      inbox: input.account,
      emailId: input.emailId ?? null,
      status: "PENDING",
    },
    select: { id: true },
  });
  return { id: row.id, receipt };
}

/**
 * Verify the payload about to be handed to the provider. On a mismatch the
 * receipt is settled REFUSED and the error propagates: nothing is written.
 */
export async function verifyInvitesOrRefuse(
  handle: InviteReceiptHandle,
  userId: string,
  payload: InvitePayload,
): Promise<void> {
  try {
    verifyReceipt(handle.receipt, {
      action: "send_invites",
      currentPayloadHash: sendInvitesPayloadHash(payload),
    });
  } catch (err) {
    await settleInviteReceipt(handle, userId, { status: "REFUSED" });
    throw err;
  }
}

/** Record the outcome; fail-soft like the send floor (a PENDING row reads "may have gone out"). */
export async function settleInviteReceipt(
  handle: InviteReceiptHandle,
  userId: string,
  outcome: SendReceiptOutcome,
): Promise<void> {
  await settleSendReceipt(handle, userId, outcome);
}

export function inviteReceiptWire(handle: InviteReceiptHandle): InviteReceiptWire {
  return {
    id: handle.id,
    v: handle.receipt.v,
    action: "send_invites",
    payloadHash: handle.receipt.payloadHash,
    approvedAt: handle.receipt.approvedAt,
  };
}
