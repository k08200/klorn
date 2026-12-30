/**
 * Quote-request progress, present only on quote requests:
 * - "awaitingQuote": a real Gmail reply reached the customer, but no reply
 *   shows a delivered quote yet (e.g. only an acknowledgement was sent).
 * - "unverified": Gmail could not be (fully) checked for a delivered quote.
 * Absent for non-quote requests and for quote requests with no reply yet.
 * Optional so clients that ignore it keep parsing the response.
 */
export type CustomerReplyQuoteStatus = "awaitingQuote" | "unverified";

/** A mail a website's contact form sent for a visitor. */
export interface WebsiteFormSource {
  /**
   * The address the visitor left, typed by a stranger and not checked: show it
   * in full before anything is sent to it. Null when the form holds none to
   * rely on; `from` is then no address to answer either.
   */
  replyTo: string | null;
  /** The name the visitor typed. */
  name?: string;
  /**
   * With `replyTo` null: addresses the answer may belong to, where the mail reads
   * as a person's own but names another address in a field. The user picks one.
   */
  choices?: string[];
}

/** The source fields shared by dated replies and undated quote requests. */
export interface CustomerReplySource {
  emailId: string;
  threadKey: string;
  from: string;
  subject: string;
  reason: string;
  quoteStatus?: CustomerReplyQuoteStatus;
  /**
   * The mailbox the request arrived in: the linked inbox account id, or null
   * for the primary account. Always sent by current servers; absent only in
   * older payloads, where the source is unknown and must not be guessed.
   */
  linkedInboxAccountId?: string | null;
  /**
   * True when the user may close the request themselves: an IMAP or Outlook mail, where a
   * reply written in another app cannot be seen, or a Gmail thread whose
   * answer Klorn could not prove. Omitted otherwise.
   */
  canMarkDone?: boolean;
  /**
   * What closing covers, sent only with `canMarkDone`: "thread" for a Gmail
   * request, where the whole thread up to this mail is closed. Absent for an
   * IMAP mail, which is closed alone. Optional so older clients keep parsing.
   */
  doneScope?: "thread";
  /** Present when the request came through a website's contact form. */
  websiteForm?: WebsiteFormSource;
}

export interface CustomerReply extends CustomerReplySource {
  deadline: string;
  dueAt: string;
  /**
   * false when the mail names no hour ("by today", "by tomorrow morning"): show
   * the day of `dueAt` and no time. Omitted when the hour is the sender's or the
   * user's own, and by an older server.
   */
  dueTimeKnown?: false;
  overdue: boolean;
}

/**
 * A clear quote request whose deadline is missing or could not be read
 * unambiguously. It has no due date until the user sets one.
 */
export type CustomerUndatedQuote = CustomerReplySource;

export interface CustomerRepliesResponse {
  replies: CustomerReply[];
  /**
   * Quote requests without a readable deadline. Omitted when empty, so older
   * clients that only read `replies` see the same payload as before.
   */
  undatedQuotes?: CustomerUndatedQuote[];
  gmailCheckIncomplete: boolean;
  nextCursor: string | null;
  /** Mails still wait to be read, so requests may be missing. Omitted otherwise. */
  stillReading?: true;
}

/**
 * PATCH /api/inbox/customer-replies/:emailId/deadline body: the user-set
 * deadline as a canonical ISO 8601 UTC instant ("2026-12-15T08:00:00.000Z").
 */
export interface CustomerReplyDeadlineRequest {
  dueAt: string;
}

export interface CustomerReplyDeadlineResponse {
  emailId: string;
  dueAt: string;
}

/** PATCH /api/inbox/customer-replies/:emailId/done body: close, or reopen, a `canMarkDone` request. */
export interface CustomerReplyDoneRequest {
  done: boolean;
}

export interface CustomerReplyDoneResponse {
  emailId: string;
  done: boolean;
}
