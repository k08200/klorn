/**
 * Wire contract for the daily Attention Receipt —
 * `GET /api/inbox/receipt/today` and `POST /api/inbox/receipt/undo/:id`.
 * Built by packages/api/src/routes/receipt.ts; rendered by the web receipt
 * page and the firewall board's receipt strip. Both sides import these
 * types, so a shape change that would desync server and client fails to
 * compile instead of failing in production.
 */

export interface ReceiptItem {
  id: string;
  title: string;
  source: string;
  type: string;
  tierReason: string | null;
  surfacedAt: string;
  /** Pushed items only: push delivery outcome. */
  pushStatus?: string;
  pushClickedAt?: string | null;
  /**
   * Auto-handled items only: whether Undo is offered. "available" = Klorn can
   * take this action back now; "undone" = it was taken back; "unavailable" =
   * it cannot be (a sent mail, an action with no inverse, one still running).
   */
  undo?: ReceiptUndoState;
}

export type ReceiptUndoState = "available" | "undone" | "unavailable";

export interface DailyReceiptSummary {
  /** Signals Klorn evaluated. */
  totalSeen: number;
  /** Pushed + pending items the user saw. */
  totalInterrupted: number;
  /** Silenced (would have been noise). */
  savedFromInbox: number;
  /** Executed without asking. */
  autoHandled: number;
  /** 1-2 sentence human summary. */
  narrative: string;
}

export interface DailyReceipt {
  /** YYYY-MM-DD in the user's timezone. */
  date: string;
  silenced: ReceiptItem[];
  queued: ReceiptItem[];
  pushed: ReceiptItem[];
  auto: ReceiptItem[];
  summary: DailyReceiptSummary;
}

/**
 * The answer to `POST /api/inbox/receipt/undo/:id`. 200 for UNDONE and
 * ALREADY_UNDONE (ok: true); 404 NOT_FOUND (missing, another user's, or never
 * ran); 409 NOT_UNDOABLE / UNDO_RUNNING; 502 UNDO_FAILED (nothing changed, a
 * retry may work).
 */
export type ReceiptUndoCode =
  | "UNDONE"
  | "ALREADY_UNDONE"
  | "NOT_FOUND"
  | "NOT_UNDOABLE"
  | "UNDO_RUNNING"
  | "UNDO_FAILED";

export interface ReceiptUndoResponse {
  ok: boolean;
  code: ReceiptUndoCode;
  message: string;
}
