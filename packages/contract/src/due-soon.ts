/**
 * Today's "Due soon" group and its "Already handled" button (DUE_DIGEST,
 * deadline plan decision 4): what the user owes that is due within 24 hours
 * or already overdue, read from the Commitment ledger. The same list is the
 * one phone alert a day sends (api pim/due-digest.ts). Absent while the flag
 * is off for the user: the routes answer the default 404.
 */

import type { DueBucket } from "./attention-v3.js";

/**
 * Where the row came from: "ask" = a request with a deadline in a mail the
 * user received; "promise" = the user's own reply promising something
 * ("I'll send it Thursday"); "ledger" = any other open commitment the user owes.
 */
export type DueSoonOrigin = "ask" | "promise" | "ledger";

export interface DueSoonItem {
  /** The Commitment id: the "Already handled" target. */
  id: string;
  title: string;
  /** ISO instant. */
  dueAt: string;
  /** The deadline as written ("by Friday", "내일까지"), when known. */
  dueText: string | null;
  /** Only "overdue", "today" or "within24h" are listed. */
  dueBucket: DueBucket;
  /** Local calendar days to the due day in the user's zone: 0 today, 1 tomorrow, negative when passed. */
  dueDays: number;
  /** false when the words do not give the hour of `dueAt`: show the day and no time. */
  dueTimeKnown?: boolean;
  /** The words the deadline was read from (quoted from the mail). */
  evidence: string | null;
  origin: DueSoonOrigin;
  /** Who the user owes it to, when known. */
  counterpartyName: string | null;
  counterpartyEmail: string | null;
  /** The mail the commitment is anchored on, to open it; null when none is stored. */
  emailId: string | null;
  subject: string | null;
  /** The connected inbox the mail lives in: null = the primary account. */
  linkedInboxAccountId: string | null;
  /** A later message suggests it was done (a reply, or the sender's "got it"). */
  completionSuggested: boolean;
}

/** GET /api/commitments/due-soon */
export interface DueSoonResponse {
  items: DueSoonItem[];
  /** The zone dueBucket and dueDays were read in (AutomationConfig.timezone). */
  timeZone: string;
  /** ISO instant the list was computed at. */
  generatedAt: string;
}

/** POST /api/commitments/due-soon/:id/handled */
export interface DueSoonHandledRequest {
  /**
   * The inbox the item was shown under (DueSoonItem.linkedInboxAccountId).
   * When given, an item that lives in another account is not found.
   */
  linkedInboxAccountId?: string | null;
}

/** The answer to "Already handled" and to its undo. */
export interface DueSoonHandledResponse {
  id: string;
  status: "OPEN" | "DONE" | "DISMISSED" | "SNOOZED";
  /** The receipt written for this act; pass it to the undo route. */
  receiptId: string;
  /** Until when the act can be undone (ISO), on "Already handled" only. */
  undoUntil?: string;
}
