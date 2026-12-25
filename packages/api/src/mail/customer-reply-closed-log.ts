/**
 * Why a request left Today's "Customers to reply", for users
 * CUSTOMER_REPLY_CLOSED_LOG_ENABLED is open to: one AnalyticsEvent row per
 * request with the mail's id, the reason and the row's own time. No mail text,
 * sender or subject. A request removed wrongly is a customer nobody answers, and
 * without this nothing tells which rule did it.
 *
 * Recorded where Klorn marks a request closed or takes that back. Not recorded,
 * as nothing is marked: a mail that is older than the window, moved to spam or
 * trash, in a disconnected mailbox, relabelled, or given a later deadline.
 *
 * Rows go with the account's data (purge-user-data.ts) and after the 100 days
 * of quote-request-read-retention.ts. The fence trigger leaves AnalyticsEvent
 * alone, so the write checks for a wipe itself.
 */

import { writeUnlessWiped } from "../privacy/account-write-check.js";
import { logDbFailure } from "../report-db-failure.js";
import { workStartedAt } from "../work-context.js";
import type { QuoteDeliveryEvidence } from "./gmail-quote-delivery.js";

export const CLOSED_EVENT = "customer_request_closed";

export type ClosedBy =
  /** The user's reply in Gmail; for a request that asks for no quote. */
  | "reply-in-gmail"
  /** A reply sent through Klorn (IMAP, Outlook). */
  | "reply-in-klorn"
  /** A reply that hands over the quote, and which rule said so. */
  | `quote-${QuoteDeliveryEvidence | "main-rule"}`
  /** "Mark as done". */
  | "by-hand"
  /** "Mark as done" taken back: the request is on the list again. */
  | "reopened";

/** Never throws: the request is closed either way. */
export async function logCustomerReplyClosed(
  userId: string,
  mails: ReadonlyArray<{ id: string }>,
  by: (emailId: string) => ClosedBy | undefined,
): Promise<void> {
  const data = mails.flatMap(({ id }) => {
    const why = by(id);
    return why ? [{ userId, event: CLOSED_EVENT, meta: { emailId: id, by: why } }] : [];
  });
  if (!data.length) return;
  try {
    await writeUnlessWiped(userId, workStartedAt(), (tx) => tx.analyticsEvent.createMany({ data }));
  } catch (err) {
    logDbFailure("[customer-replies] close reason not kept", err);
  }
}
