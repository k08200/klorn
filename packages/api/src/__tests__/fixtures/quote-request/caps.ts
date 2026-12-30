/**
 * What the model read's daily limit leaves unread, by arithmetic on the
 * module's own MAX_READS_PER_DAY. Reads are counted apart from mail sorting, so
 * how much was sorted that day, or when Today was opened, does not change it.
 */

import { MAX_READS_PER_DAY } from "../../../mail/quote-request-model-queue.js";

/**
 * Days in a row, each with this many new mails for the model: what is left
 * unread at the end of each, when Today is opened at least once a day.
 */
export function leftAfterEachDay(forModel: readonly number[]): number[] {
  let waiting = 0;
  return forModel.map((arrived) => {
    waiting = Math.max(0, waiting + arrived - MAX_READS_PER_DAY);
    return waiting;
  });
}
