/**
 * Approvals: the actions Klorn proposes and the user decides on
 * (packages/api/src/routes/chat-pending-actions.ts).
 */

/** How a proposal ended, or where it stands. A client shows this, never its own reading of `result`. */
export type ApprovalOutcome =
  /** Waiting for the user. */
  | "PENDING"
  /** Approved; held, running or waiting for a retry. */
  | "RUNNING"
  | "DONE"
  /**
   * The last attempt did not succeed. For a mail this does NOT prove that
   * nothing went out (on older rows an earlier attempt's answer may have been
   * lost): tell the user to check Sent before sending again.
   */
  | "FAILED"
  /** A send whose answer was lost: it may have gone out. */
  | "UNKNOWN"
  | "REJECTED"
  /** The user changed the draft and sent it themselves: a mail did go out. */
  | "EDITED_SENT"
  /** Nobody decided in time. Nothing ran. */
  | "EXPIRED"
  /** A newer draft took its place. Nothing ran. */
  | "SUPERSEDED"
  /** A held send was cancelled before it left. */
  | "CANCELLED";

/**
 * On every row of `GET /api/chat/pending-actions` and
 * `GET /api/chat/conversations/:id/pending-actions`, next to the stored fields.
 */
export interface ApprovalClientFields {
  outcome: ApprovalOutcome;
  /** The version of a prepared mail (recipient, subject, body, answered mail); null for anything else. */
  draftVersion: string | null;
  /** The account a mail leaves from: "primary" or a linked inbox id; null when unknown or not a mail. */
  fromInbox: string | null;
}

/** Body of `POST /api/chat/pending-actions/:id/approve`. All optional. */
export interface ApproveActionRequest {
  autoAllow?: boolean;
  /**
   * The version the user was shown. When the stored draft is another one, the
   * answer is 409 DRAFT_CHANGED and nothing runs. Absent or null = no check.
   */
  draftVersion?: string | null;
}

/** `code` of an approve call that was refused or did not succeed. */
export type ApproveErrorCode =
  /** 409: the draft is not the one that was shown. Nothing ran. */
  | "DRAFT_CHANGED"
  /** 400 / 409: decided before, perhaps by an approval whose answer was lost. */
  | "ACTION_ALREADY_DECIDED"
  /** 502: the answer to the send was lost; it may have gone out. */
  | "SEND_OUTCOME_UNKNOWN"
  /** 500: the attempt failed; see `FAILED` above for what that proves. */
  | "ACTION_FAILED"
  /** 410: a proposal of a kind that no longer runs. */
  | "UNDO_PROPOSAL_RETIRED"
  | "AGENT_MAIL_TOOL_RETIRED";
