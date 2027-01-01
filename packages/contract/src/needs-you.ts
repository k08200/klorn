import type { CustomerReplyQuoteStatus } from "./customer-replies.js";
import type { LiveTier } from "./firewall.js";

/**
 * `GET /api/today/needs-you` (shell-ia.md §4.2, §8.2; behind SHELL_V3).
 *
 * "Needs you" is a VIEW, not a lane: one ranked list of everything that waits
 * on the user's own decision or action, across lane mail and non-lane items.
 * QUEUE as a whole is never part of it — that is what keeps the count small
 * enough to mean something; `queueMail` is at most five of its mails. `needsYouCount` is the app's ONE number badge (Today header,
 * Today nav, bell "For you", Dock / taskbar, tab title, phone icon); every
 * client shows this server number and never computes its own.
 */

/** Where an item comes from. Not a lane: lane and non-lane sources mix here. */
export type NeedsYouKind =
  /** An open customer reply / quote request due today or overdue, or a quote with no date yet. */
  | "replyDeadline"
  /** PUSH-lane mail inside Today's window that is unread or needs a reply. */
  | "pushMail"
  /** MEETING-lane mail inside Today's window that is unread or needs a reply. */
  | "meeting"
  /**
   * QUEUE-lane mail that waits for the user's own answer or decision
   * (HOME_QUEUE_MINE_ENABLED, People home only; at most five). Sent only to a
   * client that asks with `own=1`, and never named in `incomplete`.
   */
  | "queueMail"
  /** A PendingAction (status PENDING) the assistant proposed and the user has not decided. */
  | "approval"
  /** A connected mail account whose sync fails or whose credentials were refused. */
  | "account";

/**
 * The one primary action a row offers. Approving a send never happens from the
 * row: `review` opens the draft first (deterministic floor, shell-ia.md §4.2).
 */
export type NeedsYouAction =
  | "reply"
  | "open"
  | "respond"
  | "setDeadline"
  | "review"
  | "reconnect"
  | "checkAccount";

export interface NeedsYouItem {
  /** Stable across requests and unique in the list: `<kind>:<sourceId>`. */
  id: string;
  kind: NeedsYouKind;
  /** The underlying record: EmailMessage id, PendingAction id, or account id ("primary" for the primary Google inbox). */
  sourceId: string;
  /** One line: the subject, the proposal's target, or the account address. */
  title: string;
  /** Why it needs the user, in plain words (the deadline, the lane reason, the sync failure). */
  why: string;
  /**
   * The mail account the item belongs to: the LinkedInboxAccount id, or null
   * for the primary account. Also null for an approval with no source mail.
   * Every follow-up call must pass this id on (multi-inbox rule).
   */
  inboxAccountId: string | null;
  /** The account's display label: the user's own name for it when set, else its address; null when unknown. */
  inboxLabel: string | null;
  primaryAction: NeedsYouAction;
  /** In-app path the row opens, e.g. `/email/<id>`, `/assistant/approvals`, `/settings/accounts`. */
  href: string;
  /** ISO time the rank used: the deadline for a reply deadline, else when the item arrived. Null when unknown. */
  at: string | null;
  /**
   * On a reply deadline, false when the mail names no hour ("by today", "by tomorrow morning"): show
   * the day of `at` and no time. Omitted
   * when the hour is the sender's or the
   * user's own, and by an older server.
   */
  dueTimeKnown?: false;
  /** The sender's From value, on mail rows only; the People home groups by it. Absent on an older API. */
  from?: string;
  /** The mail's lane, on mail rows whose lane was read. Absent on an older API. */
  tier?: LiveTier;
  /**
   * On a quote request the user already answered: the quote itself has not gone
   * out ("awaitingQuote"), or that cannot be told. Absent before any answer, and
   * on an older API.
   */
  quoteStatus?: CustomerReplyQuoteStatus;
  /**
   * Start times the mail offers for a meeting, soonest first, all still ahead
   * (ISO). No end: the mail's length for it is not read. On mail rows only;
   * absent when it offers none, and on an older API.
   */
  offeredTimes?: string[];
  /** True only for a reply deadline already past. */
  overdue: boolean;
}

/** A source that could not be read this time; its items are missing, not zero. */
export type NeedsYouSource = NeedsYouKind;

export interface NeedsYouResponse {
  /** Ranked: reply deadlines, PUSH mail, MEETING mail, approvals, undated quotes, own QUEUE mail, accounts (shell-ia.md §4.2). */
  items: NeedsYouItem[];
  /**
   * The one number: `items.length`. For a user with the four states
   * (FOUR_STATES_ENABLED) the matters that are theirs, as in Mail; approvals and accounts
   * stay in `items` and are not counted.
   */
  needsYouCount: number;
  /** Sources that failed; the list and count are then a lower bound. Empty when complete. */
  incomplete: NeedsYouSource[];
  /** ISO time the list was built. */
  generatedAt: string;
}
