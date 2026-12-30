/**
 * Whether a mail hands its reader a coupon, credit or gift of their own, and
 * which: the value, the code to copy and the last day. Fixed rules on the mail's
 * own words, no model call.
 *
 * A coupon counts only when its own sentence hands it to the reader ("we've added",
 * "please use", "your next order"), and the mail says why (an order, a complaint, a
 * birthday) or that they already have it ("in your account"). Mail sent to a list
 * needs both, and an advertisement never counts. A doubt means no: a missed coupon is still
 * in the mail, a newsletter's "20% off" on Home would be noise.
 */

import { isClearMarketing } from "../judge/keyword-policy.js";
import { stripQuotedReply } from "../judge/v3/due-refine.js";
import { lastDayIn } from "./day-text.js";
import { MONEY, type Money, readMoney } from "./money-text.js";
import { isVerificationSubject } from "./verification-code.js";

export type CouponKind = "coupon" | "credit" | "gift";

export interface CouponFacts {
  kind: CouponKind;
  percent: number | null;
  value: Money | null;
  code: string | null;
  /** YYYY-MM-DD, the last day it can be used; null when the mail names none. */
  lastDay: string | null;
}

export interface CouponMail {
  subject: string;
  body: string | null;
  labels: readonly string[];
  /** It came with a List-Unsubscribe header. */
  list: boolean;
  /** The local day it arrived, YYYY-MM-DD. */
  receivedDay: string;
}

const BODY_CHARS = 8_000;
/** An ordinary mail has far fewer; it bounds what a hostile one costs. */
const MAX_SENTENCES = 300;
const MAX_SENTENCE_CHARS = 600;
/** Sentences on each side of the coupon's own that may say why, the code or the last day. */
const NEAR = 2;
const DAYS_NEAR = 5;
const MAX_COUPON_LINES = 20;

const KINDS: [CouponKind, RegExp][] = [
  [
    "gift",
    /\b(?:e-?)?gift\s?(?:card|certificate|voucher)s?\b|기프트\s?카드|상품권|기프티콘|礼品卡|购物卡|礼金/iu,
  ],
  [
    "credit",
    /\b(?:store|account|shop|promotional|promo|service|travel|bonus|courtesy|statement)\s+credits?\b|\bcredits?\s+(?:of|worth)\b|(?:\d|\d\.\d\d)\s+(?:in\s+)?(?:[a-z]+\s+)?credits?\b(?!\s*(?:card|note|score|hours?))|적립금|크레딧|抵用金/iu,
  ],
  [
    "coupon",
    /\bcoupons?\b|\bvouchers?\b|\byour\s+next\s+(?:[a-z]+\s+){1,3}is\s+\d{1,2}%\s+off\b|\b[Uu]se\s+["“]?[A-Z][A-Z0-9]{3,19}["”]?\s+(?:for|to\s+(?:get|take|save))\b[^.\n]{0,40}\b(?:off|discount)\b|\b(?:promo(?:tion(?:al)?)?|discount|offer|reward)\s+codes?\b|\bcode\b[^.\n]{0,60}\b(?:off|discount)\b|\b(?:off|discount)\b[^.\n]{0,60}\bcode\b|쿠폰|할인\s?(?:코드|권)|优惠[券码]|折扣[券码]|代金券|抵用券|红包/iu,
  ],
];

/** For everybody: never one person's coupon. */
const EVERYONE =
  /\b(?:everyone|everybody|anyone|all\s+(?:of\s+)?(?:our\s+)?(?:customers|members|subscribers|users|shoppers|readers))\b|(?:전|모든|전체)\s?(?:회원|고객|구독자|이용자)|누구나|선착순|(?:所有|全体)(?:客户|会员|用户|顾客)|人人|\(광고\)|\[광고\]|\(AD\)/iu;
/** Work about coupons, not a coupon. */
const ABOUT_COUPONS =
  /\b(?:drafts?|campaigns?|mock-?ups?|copy\s+deck|a\/b\s+test)\b|시안|초안|캠페인|정산|기획안|제휴|제안|草稿|方案|结算/iu;
/** Something the reader would have to do first, or do for it. */
const TO_EARN =
  /\b(?:refer|invite)\s+(?:a|your|\w+)\s?(?:friends?|colleagues?)?|\b(?:earn|win|enter\s+to|chance\s+to|sign\s+up\s+(?:to|for|and)|join\s+(?:now|today)|when\s+you\s+(?:join|sign|refer|open)|if\s+you\s+(?:join|sign|refer|complete|leave|write|upgrade|renew))\b|(?:추천|초대|가입|작성|참여|등록|남겨)(?:해\s?)?\s?(?:하시?면|주시면|시\s)|응모|추첨|(?:邀请|推荐)好友|(?:注册|参与|完成)[^。\n]{0,12}(?:可获|即可|即送)|抽奖/iu;
/** Spent, over, refused, somebody else's, asked for, or a rate of exchange. */
const NOT_OURS =
  /\b(?:has\s+(?:already\s+)?(?:expired|been\s+(?:used|redeemed))|(?:was|were|been)\s+(?:applied|used|redeemed|delivered)(?!\s+to\s+your\s+(?:account|next))|(?:coupon|code|voucher|credit|discount|card)s?\s+(?:\S+\s+)?(?:applied|used|redeemed|expired)(?!\s+to\s+your\s+(?:account|next))|(?:does\s?n.?t|did\s?n.?t|not|won.?t)\s+work|invalid|you\s+(?:sent|bought|purchased|ordered)|(?:please|to|can\s+you|could\s+you)\s+(?:buy|purchase|send\s+(?:me|us))|send\s+me|points?|to\s+your\s+(?:original\s+)?(?:card|bank|payment))\b|만료(?:되었|됐|된)|사용\s?(?:완료|하셨|하신|되었|됐)|적용(?:되었|됐|된|\s?완료)|(?:쿠폰|코드)[^.\n]{0,20}(?:안\s?(?:돼|되)|오류)|소멸(?:되었|됐)|차감|선물하신|보내신|(?:구매|구입|사서|보내)\s?(?:해\s?)?(?:주세요|주시|부탁)|포인트|积分|(?:请|帮我)[^。\n]{0,6}(?:买|购买)|已(?:使用|过期|失效|抵扣)|无法使用|用不了/iu;
const QUESTION = /[?？]\s*$/u;

/** Why it is this person's: what they did, or what happened to them. */
const CAUSE =
  /\b(?:receipt\s+(?:for|from)|sorry|apolog\w+|inconvenience|frustrat\w+|let\s+you\s+down|make\s+(?:it\s+up|this\s+right|things\s+right)|goodwill|your\s+(?:recent\s+|last\s+|first\s+)?(?:order|purchase|stay|visit|booking|flight|trip|claim|ticket|case|complaint|feedback|review|survey|return|patience|birthday|anniversary|loyalty|delivery)|happy\s+birthday|birthday\s+(?:gift|treat|coupon|credit)|(?:your\s+friend|\w+)\s+(?:joined|signed\s+up)\s+(?:with|using|through)|thank(?:s|\s+you)\s+for\s+(?:your|being|waiting|ordering|shopping|staying|visiting|letting|reporting|taking))\b|죄송|미안|사과|불편을?\s?(?:드|끼)|생일|(?:주문|구매|이용|후기|리뷰|설문|문의|예약|방문|신고|양해|기다려|참여)(?:에|을|를)?\s?(?:해\s?)?(?:주셔서|주신|감사|하신|해\s?주)|(?:후기|리뷰|설문)\s?(?:작성|참여)\s?(?:감사|보상|적립)|기다려\s?주셔서|抱歉|歉意|对不起|不便|致歉|补偿|生日|感谢您(?:的|购买|参与|耐心|反馈|评价|下单|光临)/iu;
/** The coupon's own sentence puts it in the reader's hands. */
const GIVEN =
  /\b(?:(?:we.?ve|we\s+have|i.?ve|i\s+have|we|i)\s+(?:just\s+)?(?:added|credited|issued|applied|put|attached|included|sent|created|given)|(?:has|have)\s+been\s+(?:added|credited|issued|applied|deposited)|(?:was|were)\s+(?:added|credited|issued)|you(?:.?ve|\s+have)?\s+(?:just\s+)?(?:received|been\s+given|got)|(?:we|i).?d\s+like\s+to\s+(?:offer|give|send)|please\s+(?:accept|use|enjoy)|here(?:.?s|\s+is|\s+are)\s+(?:a|an|your|the|\$?\d+)|you\s+will\s+find\s+your|sent\s+you|is\s+yours|your\s+(?:birthday|anniversary)\s+(?:gift|coupon|voucher|credit|treat)|(?:your|a)\s+next\s+(?:[a-z]+\s+)?(?:one|order|purchase|visit|stay|booking|trip|ride|meal|dinner|month)|(?:off|discount)[^.\n]{0,20}\snext\s+time)\b|(?:발급|지급|적립|발송|제공)(?:해\s?|하여\s?)?(?:드렸|드립|드리|되었|됐|했|완료)|(?:보내|넣어|준비해|담아|함께)\s?(?:드렸|드립|드리)|(?:쿠폰|할인권|상품권|적립금|코드|기프티콘)(?:을|를|도)?\s?(?:함께\s?)?(?:드립니다|드려요|드릴게요)|다음\s?(?:주문|구매|방문|이용|결제)|재(?:구매|방문)|(?:为|给|向)您[^。\n]{0,14}(?:发放|存入|赠|送|奉上)|(?:送|赠送|赠与)您|您(?:已)?(?:收到|获得)|已(?:发放|存入|到账)|下次/iu;
/** The receipt of the reader's own order: a code printed on it is theirs to use. */
const RECEIPT =
  /\breceipt\b|\bthank(?:s|\s+you)\s+for\s+your\s+(?:order|purchase)|\bpaid\s+by\s+card\b|영수증|주문해\s?주셔서|구매해\s?주셔서|收据|感谢您的(?:购买|下单|订单)/iu;
/** Mail about an order or a payment: where a coupon of the same shop is of use. */
const ORDER_OR_PAYMENT =
  /\b(?:orders?|purchase|payment|receipt|invoice|checkout|cart)\b|주문|결제|구매|장바구니|영수증|订单|支付|付款|购买|收据/iu;
export function isShopMail(subject: string, body: string | null): boolean {
  return ORDER_OR_PAYMENT.test(`${subject}\n${(body ?? "").slice(0, 1_500)}`);
}
/** Words that it is already in the reader's account or hands: no further reason is needed. */
const RECEIVED =
  /\b(?:(?:to|in|on)\s+your\s+(?:account|wallet|profile|workspace)|credited\s+your\s+account|sent\s+you|you(?:.?ve|\s+have)?\s+(?:just\s+)?(?:received|been\s+given)|is\s+yours|issued)\b|(?:계정|고객님|회원님)[^.\n]{0,12}(?:지급|발급|적립)|(?:발급|지급|발송)(?:해\s?)?(?:드렸|되었|됐|했)|보내\s?드렸|(?:为|向)您[^。\n]{0,14}(?:发放|存入)|送您|您收到|已(?:发放|存入|到账)/iu;
/** "up to 40% off": a shop's sale, not a value. */
const UP_TO = /\bup\s+to\s+[^\s]{0,3}\d|최대\s?\d|最高\s?\d/iu;

const PERCENT_RES: [RegExp, (n: number) => number][] = [
  [/(?<![\d.])(\d{1,2}(?:\.5)?)\s?%\s?(?:off\b|discount\b|할인|쿠폰)/iu, (n) => n],
  [/(?:discount|할인)[^.\n\d]{0,12}(?<![\d.])(\d{1,2})\s?%/iu, (n) => n],
  [/(?<!\d)(\d{2})\s?折/u, (n) => 100 - n],
  [/(?<![\d.])(\d(?:\.\d)?)\s?折/u, (n) => Math.round(100 - n * 10)],
];
const WORTH_AFTER = String.raw`\s?(?:(?:in|of)\s+)?(?:[a-z]+\s+){0,2}(?:off\b|discount|credits?\b|coupon|voucher|gift|할인|쿠폰|상품권|기프트|적립|크레딧|优惠|代金|抵用|礼品|红包|购物|无门槛)`;
const VALUE_THEN_NOUN = new RegExp(`(${MONEY})(?:의|짜리|권)?${WORTH_AFTER}`, "iu");
const NOUN_THEN_VALUE = new RegExp(
  String.raw`(?:credits?|coupon|voucher|gift\s?card|쿠폰|상품권|기프트\s?카드|적립금|크레딧|优惠券|代金券|礼品卡|抵用券|红包)(?:\s?[(（:：]?\s?|\s+(?:of|for|worth)\s+)(${MONEY})`,
  "iu",
);
/** "满100减20": what it takes off, not what must be spent. */
const MINUS_ZH = /减\s?(\d{1,6})\s?元?/u;

const CODE_WORD = String.raw`(?:(?:coupon|promo(?:tion(?:al)?)?|discount|voucher|gift\s?card|offer|reward|redemption|claim)\s+(?:code|number|no\.?)|\bcode|쿠폰\s?(?:번호|코드)|할인\s?코드|코드|(?:상품권|기프트\s?카드|핀|pin)\s?번호|优惠[码券]码?|兑换码|券码|卡号|折扣码)`;
const CODE_RE = new RegExp(
  String.raw`${CODE_WORD}(?:\s*(?:is|below|here|은|는|为|是))?\s*[:：]?\s*\n?\s*["'“‘「\[(*]{0,3}([A-Za-z0-9](?:[A-Za-z0-9_-]{2,28})[A-Za-z0-9])(?![A-Za-z0-9_-])`,
  "giu",
);
/** "here is a code for 25% off: PARCEL25" */
const CODE_AFTER_COLON =
  /\b(?:codes?|coupon|voucher)\b[^.:：\n]{0,60}[:：]\s*["'“‘*]{0,3}([A-Z0-9][A-Z0-9_-]{2,28}[A-Z0-9])(?![A-Za-z0-9_-])/gu;
/** "AB12CD34, EF56GH78": a batch, not one person's code. */
const CODE_LIST =
  /(?<![A-Z0-9_-])(?=[A-Z0-9_-]*\d)[A-Z0-9_-]{5,20}(?:\s*[,;、]\s*|\s+)(?=[A-Z0-9_-]*\d)[A-Z0-9_-]{5,20}(?![A-Z0-9_-])/u;
/** "Use SPRING for 10% off": the code without the word. */
const CODE_IN_USE =
  /\b[Uu]se\s+["“]?([A-Z][A-Z0-9]{3,19})["”]?\s+(?:for|to\s+(?:get|take|save))\b/gu;
const CODE_FIRST =
  /(?<![A-Za-z0-9_-])([A-Z0-9][A-Z0-9_-]{3,28})["'”’*]{0,3}\s*(?:쿠폰\s?)?(?:코드|优惠码|code\b)/gu;
const OTHER_CODES =
  /\b(?:zip|postal|area|country|tracking|verification|security|source|qr|bar|dress|error|sign-?in|access)\s+code|인증\s?(?:번호|코드)|운송장|우편번호|验证码/iu;

/** Written as a code: capitals or digits, not an ordinary word after "code". */
function looksLikeCode(text: string): boolean {
  if (/^\d+$/.test(text)) return text.length >= 8;
  const letters = text.replace(/[^A-Za-z]/g, "");
  return /\d/.test(text) || (letters.length >= 4 && letters === letters.toUpperCase());
}

function codesIn(text: string): Set<string> {
  const codes = new Set<string>();
  if (OTHER_CODES.test(text)) return codes;
  for (const pattern of [CODE_RE, CODE_AFTER_COLON, CODE_IN_USE, CODE_FIRST]) {
    for (const [, code] of text.matchAll(pattern)) if (looksLikeCode(code)) codes.add(code);
  }
  return codes;
}

function worthIn(text: string, wholeMail: string): Pick<CouponFacts, "percent" | "value"> {
  for (const [pattern, percentOf] of PERCENT_RES) {
    const match = pattern.exec(text);
    const percent = match ? percentOf(Number(match[1])) : 0;
    if (percent > 0 && percent <= 100) return { percent, value: null };
  }
  const minus = MINUS_ZH.exec(text);
  if (minus) return { percent: null, value: { amount: Number(minus[1]), currency: "CNY" } };
  const match = VALUE_THEN_NOUN.exec(text) ?? NOUN_THEN_VALUE.exec(text);
  const value = match ? readMoney(match[1], wholeMail) : null;
  return { percent: null, value: value && value.amount > 0 ? value : null };
}

/** Sentences and lines, in order. */
function sentencesOf(text: string): string[] {
  return text
    .split(/\r?\n|(?<=[.!?])\s+(?=\S)|(?<=[。！？])/u)
    .map((part) => part.slice(0, MAX_SENTENCE_CHARS).replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const UNTIL =
  /\b(?:valid|expir\w+|until|till|through|by|before|good\s+(?:for|until|through)|within|use\s+(?:it|by|before)|ends?)\b|까지|유효|만료|이내|동안|사용\s?기[간한]|有效|天内|月内|截止|之前|前使用|到期|~|–/iu;

function lastDayOf(sentences: readonly string[], at: number, from: string): string | null {
  const near = sentences
    .map((text, i) => ({ text, away: Math.abs(i - at) }))
    .filter(({ text, away }) => away <= DAYS_NEAR && UNTIL.test(text))
    .sort((a, b) => a.away - b.away);
  for (const { text } of near) {
    const day = lastDayIn(text, from);
    if (day) return day;
  }
  return null;
}

const doubtful = (sentence: string): boolean =>
  NOT_OURS.test(sentence) || TO_EARN.test(sentence) || QUESTION.test(sentence);

export function readCoupon(mail: CouponMail): CouponFacts | null {
  if (mail.labels.includes("SPAM") || mail.labels.includes("TRASH")) return null;
  if (isVerificationSubject(mail.subject)) return null;
  const own = stripQuotedReply((mail.body ?? "").slice(0, BODY_CHARS));
  const text = `${mail.subject}\n${own}`;
  if (!KINDS.some(([, noun]) => noun.test(text)) || EVERYONE.test(text) || ABOUT_COUPONS.test(text))
    return null;
  const toMany = mail.list || isClearMarketing({ labels: [...mail.labels], subject: mail.subject });
  const sentences = sentencesOf(text).slice(0, MAX_SENTENCES);
  const naming = sentences.flatMap((sentence, at) => {
    const kind = KINDS.find(([, noun]) => noun.test(sentence))?.[0];
    return kind ? [{ sentence, at, kind }] : [];
  });
  // More coupon lines than one person is ever given: a flyer.
  if (naming.length > MAX_COUPON_LINES) return null;
  const receipt = !toMany && RECEIPT.test(text);

  for (const { sentence, at, kind } of naming) {
    if (doubtful(sentence) || UP_TO.test(sentence)) continue;
    // On a receipt the code and its worth in one sentence are enough.
    const printed =
      receipt && codesIn(sentence).size === 1 && worthIn(sentence, text).percent !== null;
    if (!printed && !GIVEN.test(sentence)) continue;
    const near = sentences
      .slice(Math.max(0, at - NEAR), at + NEAR + 1)
      .filter((part) => !doubtful(part));
    const around = near.join("\n");
    // A thank-you or an apology near a coupon proves little by itself: the coupon's
    // own sentence must hand it over, and mail to a list needs the reason and that
    // it is already theirs.
    const cause = printed || CAUSE.test(around);
    const received = RECEIVED.test(sentence);
    if (toMany ? !(cause && received) : !(cause || received)) continue;
    const codes = codesIn(around);
    // Several codes to choose from is a flyer or a batch.
    if (codes.size > 1 || (codes.size === 1 && CODE_LIST.test(around))) return null;
    const code = [...codes][0] ?? null;
    const own = worthIn(sentence, text);
    const worth = own.percent !== null || own.value !== null ? own : worthIn(around, text);
    if (!code && worth.percent === null && worth.value === null) continue;
    const lastDay = lastDayOf(sentences, at, mail.receivedDay);
    if (lastDay !== null && lastDay < mail.receivedDay) return null;
    return { kind, ...worth, code, lastDay };
  }
  return null;
}
