/** The plans (GET /api/billing/status, and the refusal when a weekly taste is used up). */

/** What Free includes a few times a week, of what Pro does without counting. */
export type TasteKind = "reply_draft" | "question" | "from_mail" | "summary" | "bulk";

export interface WeeklyTasteWire {
  kind: TasteKind;
  used: number;
  limit: number;
}

/**
 * What Settings tells this kind of account about its AI use, beside the share
 * (GET /api/usage/share). Free sees counts, a paid plan the week in percent, a
 * company seat the common pot. No name and no figure of anybody else.
 */
export interface UsagePerson {
  who: "free" | "trial" | "paid" | "seat";
  plan: string;
  trialEndsAt: string | null;
  /** Free only. */
  tastes: WeeklyTasteWire[] | null;
  /** What used most of Klorn's AI this week, the most first; at most three. */
  most: UsagePart[];
  /** A model that uses less than the first of `most`, when there is one. */
  smaller: string | null;
  /** Spent on the user's own key this calendar month (UTC), US cents at the provider's prices. */
  ownKeyMonthCents: number | null;
  /** In percent of the team's week. `usedPercent` is stepped, so nobody's own use can be read off. */
  pot: { usedPercent: number; minePercent: number } | null;
  /** Max can be bought by this person; absent = not, so it is not named. */
  maxOnSale?: boolean;
}

/** `percent` of what was used this week, whatever the limit. */
export interface UsagePart {
  work: UsageWork;
  model: string;
  percent: number;
}

/** A kind of AI work, or reading attached pictures. */
export type UsageWork = "sorting" | "summaries" | "chat" | "drafts" | "agent" | "pictures";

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
