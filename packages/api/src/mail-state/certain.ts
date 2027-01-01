/**
 * What a new mail means where no model has to be asked: a sender that failed the check, a
 * code, an advertisement to a list, a parcel that moves in a matter Klorn already knows.
 * In any doubt it returns null and the mail is read.
 */

import type { MailState } from "@klorn/contract";
import { LOSS } from "../judge/v3/home-mine.js";
import { isVerificationSubject } from "../mail/verification-code.js";
import type { SenderCheck, Settled } from "./settle.js";

export interface CertainMail {
  subject: string;
  body: string;
  labels: readonly string[];
  hasListUnsubscribe: boolean;
  senderCheck: SenderCheck;
  suspicious: boolean;
  /** The matter before this mail; null for a new one. */
  before: MailState | "new" | null;
  /** The matter is a purchase on its way (59), and this mail names its number. */
  knownOrder: boolean;
}

const HEAD = 4_000;
/** A list mail that may be about money, an account or something the owner has. */
const PERSONAL =
  /\b(?:invoice|receipt|payment|charged|refund|your (?:order|account|subscription|plan|balance|credit|points)|password|security)\b|청구|결제|환불|영수증|주문|계정|비밀번호|적립|포인트|크레딧|잔액|账单|付款|扣款|退款|订单|账户|密码|积分|余额/iu;
const OFFER =
  /\(광고\)|\[광고\]|할인|쿠폰|세일|특가|무료\s*체험|\d\s*% ?(?:off|할인)|\b(?:sale|discount|coupon|promo code|free trial)\b|折扣|优惠|促销|特价/iu;
export const DELIVERED =
  /\b(?:has been|was|is) delivered\b|\bdelivered\b\s*[:!.]|배송\s?(?:이\s?)?완료|배달\s?(?:이\s?)?완료|已(?:经|經)?(?:签收|簽收|送达|送達|妥投)|已?完成(?:配送|派送)|派送成功/iu;
export const NOT_DELIVERED =
  /\b(?:could not|couldn't|cannot|unable|failed|not|attempted|will be|to be)\b[^.\n]{0,40}\bdeliver|미배송|배송\s?(?:실패|지연|예정)|未能|派送失[败敗]|延[误誤]/iu;

const state = (state: MailState, reason: string, ring = false): Settled => ({
  state,
  reason,
  ring,
});

export function certainState(mail: CertainMail): Settled | null {
  if (mail.senderCheck === "fail" || mail.suspicious) return state("see", "caution");
  if (mail.senderCheck !== "pass") return null;
  const text = `${mail.subject}\n${mail.body.slice(0, HEAD)}`;
  // Only a mail that starts its own matter: a code or an offer never decides about another.
  if (mail.before === null) {
    if (isVerificationSubject(mail.subject)) return state("done", "s51", true);
    if (
      mail.hasListUnsubscribe &&
      // Both: Gmail files bills, forms and farewells of a service under Promotions too.
      mail.labels.includes("CATEGORY_PROMOTIONS") &&
      OFFER.test(mail.subject) &&
      !LOSS.test(text) &&
      !PERSONAL.test(text)
    ) {
      return state("done", "s72");
    }
  }
  if (mail.knownOrder && mail.before !== "mine" && DELIVERED.test(mail.subject)) {
    return NOT_DELIVERED.test(text) ? null : state("done", "delivered");
  }
  return null;
}
