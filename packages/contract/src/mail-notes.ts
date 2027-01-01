import type { KeptCouponWire } from "./coupons.js";

/**
 * `GET /api/email/:id/notes`: what Klorn itself has to say about one open mail.
 * No model call. A closed part answers as if it had nothing to say.
 */
export interface MailNotesResponse {
  emailId: string;
  /** A sign-in code's mail, and the 10-minute delete is open to the user but was never on. */
  offerCodeTidy: boolean;
  /** A recurring bill clearly higher than the user's own last ones; null otherwise. */
  bill: HigherBill | null;
  /** On Free under the new plans, instead of `bill`: it went up, not by how much or why. */
  billWentUp?: true;
  /** A coupon without a last day this shop gave the user, on its order or payment mail. */
  coupon: KeptCouponWire | null;
}

export interface HigherBill {
  /** ISO 4217, of every amount here. */
  currency: string;
  amount: number;
  /** How much more than the bill before. */
  more: number;
  /** The bill before came last month; otherwise it is "last time". */
  lastMonth: boolean;
  /** The two or three bills before, newest first. */
  earlier: { amount: number; receivedAt: string }[];
  /** The mail's own sentence that says why, word for word; null when it gives none. */
  reason: string | null;
}
