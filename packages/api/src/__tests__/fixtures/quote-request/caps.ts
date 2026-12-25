/**
 * What the model read's daily limits leave unread on a given day, by
 * arithmetic on the module's own constants: MAX_READS_PER_DAY, and no read
 * once SHARED_ALLOWANCE of the user's background calls is used by anything.
 */

import { LLM_USER_BACKGROUND_DAILY_CAP } from "../../../config.js";
import { MAX_READS_PER_DAY, SHARED_ALLOWANCE } from "../../../mail/quote-request-model-queue.js";

export interface ArrivingMail {
  /** Sorting it takes one background call. */
  sorted: boolean;
  /** From a person and not read by classifyCustomerRequest: one for the model. */
  forModel: boolean;
}

/**
 * Reads made on one day out of `waiting` older mails and the day's own.
 * "all day": Today is open throughout, so each mail is read as it comes.
 * "evening": Today is first opened after the last mail was sorted.
 */
export function readsInDay(
  day: readonly ArrivingMail[],
  opened: "all day" | "evening",
  waiting = 0,
): { reads: number; left: number } {
  let used = 0;
  let reads = 0;
  let left = waiting;
  const readNow = () => {
    while (
      left > 0 &&
      reads < MAX_READS_PER_DAY &&
      used < LLM_USER_BACKGROUND_DAILY_CAP * SHARED_ALLOWANCE
    ) {
      left -= 1;
      reads += 1;
      used += 1;
    }
  };
  for (const { sorted, forModel } of day) {
    if (sorted) used += 1;
    if (forModel) left += 1;
    if (opened === "all day") readNow();
  }
  readNow();
  return { reads, left };
}
