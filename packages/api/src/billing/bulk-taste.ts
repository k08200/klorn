/**
 * The weekly big tidy-up of the Free plan (plan-policy.ts): more than BULK_FROM
 * mails at once, or unsubscribing from more than one sender. Anything smaller, and
 * mail the user picked by hand, is never counted.
 */

import type { TasteUsedError } from "@klorn/contract";
import { isOnNewFree } from "./plan-holder.js";
import { BULK_FROM } from "./plan-policy.js";
import { giveTasteBack, takeTaste, tasteUsedBody } from "./weekly-taste.js";

export interface BulkJob {
  mails?: number;
  senders?: number;
}

export type BulkTaste =
  | { ok: true; giveBack: () => Promise<void> }
  | { ok: false; body: TasteUsedError };

const NOT_COUNTED: BulkTaste = { ok: true, giveBack: async () => {} };

export async function takeBulkTaste(
  userId: string,
  { mails = 0, senders = 0 }: BulkJob,
): Promise<BulkTaste> {
  if (mails <= BULK_FROM && senders <= 1) return NOT_COUNTED;
  if (!(await isOnNewFree(userId))) return NOT_COUNTED;
  const at = new Date();
  if (!(await takeTaste(userId, "bulk", at))) return { ok: false, body: tasteUsedBody("bulk", at) };
  return { ok: true, giveBack: () => giveTasteBack(userId, "bulk", at) };
}
