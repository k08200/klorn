/** The plans (GET /api/billing/status, and the refusal when a weekly taste is used up). */

/** What Free includes a few times a week, of what Pro does without counting. */
export type TasteKind = "reply_draft" | "question" | "from_mail" | "summary" | "bulk";

export interface WeeklyTasteWire {
  kind: TasteKind;
  used: number;
  limit: number;
}

/** What a plan card may only name while it is switched on for the user (GET /api/billing/status). */
export type PlanExtra = "coupons" | "auto_tidy" | "bills";

/** What Paddle says a change of plan costs, in the currency's lowest unit; null = it did not say. */
export interface PlanChangePreview {
  /** Charged at once; below zero, a credit for the next bills. */
  dueNow: number | null;
  thenMonthly: number | null;
  currency: string | null;
  nextBilledAt: string | null;
}

/** 403: this week's taste is used up. Nothing the person wrote is lost by it. */
export interface TasteUsedError {
  /** One sentence in English, for a client that has no words of its own. */
  error: string;
  code: "WEEKLY_TASTE_USED";
  kind: TasteKind;
  limit: number;
  /** ISO. The next Monday 00:00 UTC. */
  resetsAt: string;
}
