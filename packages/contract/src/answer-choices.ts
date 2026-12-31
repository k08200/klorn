/**
 * The People home's answer flow (PEOPLE_HOME): what one mail asks, what it
 * changes, and the answers a user can pick, each with the reply it would send.
 * Nothing here sends: the client shows the picked reply and the user presses
 * Send (POST /api/email/send), which writes the receipt.
 */

/** One answer to pick, and the reply Klorn wrote for it. */
export interface AnswerChoice {
  /** Short, in the reader's language ("네, 45일로 바꿀게요"). */
  label: string;
  /** The reply body, in the mail's own language. */
  reply: string;
}

/** A value the mail changes; both sides are quoted from the mail. */
export interface AnswerChange {
  /** What changes, in the reader's language ("대금 지급일"). */
  label: string;
  from: string;
  to: string;
}

/** The line of the mail's own file that holds the new value, split around it. */
export interface ChangedClause {
  attachmentId: string;
  /** The short line above it ("3조 대금 지급"); null when there is none. */
  heading: string | null;
  before: string;
  /** The old value, only when an earlier file of the conversation has it in the same line. */
  from: string | null;
  to: string;
  after: string;
}

/** `POST /api/email/:id/answer-choices` (404 while PEOPLE_HOME is closed to the caller). */
export interface AnswerChoicesResponse {
  emailId: string;
  /** The reply's envelope, as POST /:id/reply derives it. */
  to: string;
  subject: string;
  /** The decision the mail asks for, in the reader's language; null when it asks for none. */
  question: string | null;
  change: AnswerChange | null;
  /** Where the change stands in the mail's file; absent when it was not found, or on an older API. */
  clause?: ChangedClause;
  /** Sentences that carry the ask, verbatim from the mail body. */
  highlights: string[];
  /** Two or three, or empty: a mail with nothing to answer, or a caution. */
  choices: AnswerChoice[];
  cached: boolean;
}

/** Why a mail deserves a second look. Facts only; the client words them. */
export type MailCautionReason =
  /** No earlier mail from this address, and the user never wrote to it. */
  | { kind: "firstMail" }
  /** The address resembles a domain the user already writes to, but is not it. */
  | { kind: "lookalikeDomain"; knownDomain: string }
  /** The mail says a bank account changed. */
  | { kind: "paymentChange" };

export interface MailCaution {
  reasons: MailCautionReason[];
  /** Someone the user already writes to at the domain this one resembles. */
  knownContact: { name: string | null; address: string } | null;
}

/** `GET /api/email/:id/caution` — null when nothing stands out. No model call. */
export interface MailCautionResponse {
  emailId: string;
  caution: MailCaution | null;
}

/**
 * What a mail says that does not hold when checked, on `GET /api/email/:id` as
 * `secondLook` (MAIL_SECOND_LOOK_ENABLED). Facts only; the client words them.
 */
export type SecondLookNote =
  /** A new address's mail that looks like a scam; `giftCards`: it wants gift card numbers. */
  | { kind: "scamAsk"; giftCards: boolean }
  /** It speaks of an earlier call or agreement, and Klorn found no mail with this address. */
  | { kind: "claimsPast" }
  /** A meeting said to be settled for `at` (ISO), and the calendar has nothing then. */
  | { kind: "notInCalendar"; at: string }
  /** A file is said to be attached, and there is none. */
  | { kind: "missingFile" };
