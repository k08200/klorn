/** An approved send the user took back inside its hold (mail/send-queue.ts). */

import { db } from "../db.js";
import { CANCELLED_RESULT } from "./approval-outcome.js";

/** `ActionOutbox.lastError` of such a row. */
export const CANCELLED_LAST_ERROR = "[cancelled] The user cancelled the send before it left.";

/** The action reads as rejected, never executed or failed. */
export async function withdrawApproval(pendingActionId: string, userId: string): Promise<void> {
  await db.pendingAction.updateMany({
    where: { id: pendingActionId, userId },
    data: { status: "REJECTED", result: CANCELLED_RESULT },
  });
}
