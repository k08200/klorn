/**
 * Whether two coupons are the same one, and what is left of one the user is done with
 * once its mail is deleted: a keyed one-way mark of the shop with the code, or with the
 * worth and last day where there is no code. It tells that the shop writes about the same
 * coupon again and nothing else; without the server's key it cannot be tried against a
 * list of shops and codes.
 *
 * Same key construction as security/address-log-tag.ts, with its own purpose string.
 * Rotating JWT_SECRET changes every mark: a coupon done with before is then new once more.
 */

import { createHmac } from "node:crypto";
import type { KeptCoupon } from "@prisma/client";
import { resolveEffectiveJwtSecret } from "../auth.js";
import type { CouponFacts } from "./coupon-facts.js";
import { ownedDomain } from "./mail-caution.js";
import { isPublicMailboxDomain } from "./public-mailbox-domains.js";

/** In KeptCoupon.code; no code a mail holds has a colon in it (coupon-facts.ts). */
export const COUPON_MARK = "fp:";
/** 128 bits. */
const MARK_HEX_CHARS = 32;

/** Mail many shops send through: the same domain is not the same shop. */
const PLATFORMS = new Set([
  "amazonses.com",
  "cafe24.com",
  "mailchimpapp.net",
  "paypal.com",
  "sendgrid.net",
  "shopifyemail.com",
  "squareup.com",
  "stripe.com",
]);

/** The domain one shop owns, or the whole address where many senders share the domain. */
function shopOf(address: string): string {
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  const owned = ownedDomain(domain);
  return isPublicMailboxDomain(domain) || PLATFORMS.has(owned) ? address : owned;
}

export const sameShop = (one: string, other: string): boolean => shopOf(one) === shopOf(other);

/** What tells one coupon of a shop from another. */
export type CouponIdentity = Pick<CouponFacts, "code" | "percent" | "lastDay"> & {
  amount: number | null;
};

export const identityOf = (row: KeptCoupon): CouponIdentity => ({
  code: row.code,
  percent: row.percent,
  amount: row.amount === null ? null : Number(row.amount),
  lastDay: row.lastDay,
});

export const sameCoupon = (one: CouponIdentity, other: CouponIdentity): boolean =>
  one.code !== null || other.code !== null
    ? one.code === other.code
    : one.percent === other.percent && one.amount === other.amount && one.lastDay === other.lastDay;

export function couponMark(userId: string, address: string, coupon: CouponIdentity): string {
  const { code, percent, amount, lastDay } = coupon;
  const what = code !== null ? ["code", code] : ["worth", percent, amount, lastDay];
  const key = createHmac("sha256", resolveEffectiveJwtSecret()).update("kept-coupon-v1").digest();
  const digest = createHmac("sha256", key)
    .update(JSON.stringify([userId, shopOf(address), ...what]))
    .digest("hex");
  return `${COUPON_MARK}${digest.slice(0, MARK_HEX_CHARS)}`;
}

/** A row of a coupon done with whose mail is deleted: the mark, and when it was closed. */
export const markedRow = (row: KeptCoupon) => ({
  code: couponMark(row.userId, row.address, identityOf(row)),
  // After its last day the same code is given anew (kept-coupons.ts).
  lastDay: row.code === null ? null : row.lastDay,
  address: "",
  linkedInboxAccountId: null,
  sender: "",
  kind: "",
  percent: null,
  amount: null,
  currency: null,
  remindAt: null,
  remindedAt: null,
});
