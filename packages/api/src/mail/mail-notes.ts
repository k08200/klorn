/**
 * What Klorn itself says about one open mail (GET /api/email/:id/notes): fixed
 * rules, no model call. Each part has its own switch, and reads nothing beyond
 * the mail unless the mail is of its kind.
 */

import type { MailNotesResponse } from "@klorn/contract";
import { billCompareOpenTo, codeTidyOfferOpenTo } from "../config.js";
import { codeTidyUntried } from "./auto-tidy-settings.js";
import { higherBill, type OpenBill } from "./bill-note.js";
import { shopCoupon } from "./kept-coupons.js";
import { parseVerificationCode } from "./verification-code.js";

/** The mail auto-tidy would take: the same matcher reads its code. */
async function offerCodeTidy(userId: string, mail: OpenBill): Promise<boolean> {
  if (!codeTidyOfferOpenTo(userId)) return false;
  if (parseVerificationCode(mail.subject, mail.snippet, mail.body) === null) return false;
  return codeTidyUntried(userId);
}

export async function mailNotesFor(userId: string, mail: OpenBill): Promise<MailNotesResponse> {
  return {
    emailId: mail.id,
    offerCodeTidy: await offerCodeTidy(userId, mail),
    bill: billCompareOpenTo(userId) ? await higherBill(userId, mail) : null,
    coupon: await shopCoupon(userId, mail),
  };
}
