/**
 * Quote-request progress, present only on quote requests:
 * - "awaitingQuote": a real Gmail reply reached the customer, but no reply
 *   shows a delivered quote yet (e.g. only an acknowledgement was sent).
 * - "unverified": Gmail could not be (fully) checked for a delivered quote.
 * Absent for non-quote requests and for quote requests with no reply yet.
 * Optional so clients that ignore it keep parsing the response.
 */
export type CustomerReplyQuoteStatus = "awaitingQuote" | "unverified";

export interface CustomerReply {
  emailId: string;
  threadKey: string;
  from: string;
  subject: string;
  reason: string;
  deadline: string;
  dueAt: string;
  overdue: boolean;
  quoteStatus?: CustomerReplyQuoteStatus;
}

export interface CustomerRepliesResponse {
  replies: CustomerReply[];
  gmailCheckIncomplete: boolean;
  nextCursor: string | null;
}
