/** Coupons, credits and gifts Klorn kept from the user's mail (`GET /api/coupons`). */

export type KeptCouponKind = "coupon" | "credit" | "gift";

export interface KeptCouponWire {
  id: string;
  /** The mail it came with. */
  emailId: string;
  /** Klorn still has that mail, so it can be opened. */
  mailHere: boolean;
  sender: string;
  kind: KeptCouponKind;
  /** "15" for 15% off; null when the mail gives an amount, or only a code. */
  percent: number | null;
  amount: number | null;
  /** ISO 4217; set whenever `amount` is. */
  currency: string | null;
  code: string | null;
  /** YYYY-MM-DD, the last day it can be used; null when the mail names none. */
  lastDay: string | null;
}

export interface KeptCouponsResponse {
  /** Soonest last day first; those without one come last. */
  coupons: KeptCouponWire[];
}
