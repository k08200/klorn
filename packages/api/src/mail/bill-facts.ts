/**
 * What a recurring bill says, for comparing it with the user's own earlier ones:
 * its kind (electricity, phone …), the amount to pay and the customer number.
 * Fixed rules on the mail's own words. Anything that reads two ways is null: a
 * wrong comparison is worse than none.
 */

import { stripQuotedReply } from "../judge/v3/due-refine.js";
import { billTotal } from "./bill-total.js";
import { simplified } from "./han-text.js";
import { findMoney, type Money } from "./money-text.js";

export const BILL_KINDS = [
  "electricity",
  "gas",
  "water",
  "heating",
  "phone",
  "internet",
  "housing",
  "insurance",
  "card",
  "cloud",
  "subscription",
  /** Whatever it is for, it is taken automatically: that alone makes it recurring. */
  "automatic",
  /** No known kind: only a sender whose bills hardly change is compared (compareBill). */
  "other",
] as const;
export type BillKind = (typeof BILL_KINDS)[number];

export interface BillFacts extends Money {
  kind: BillKind;
  /** The subject or the sender says the kind; a word somewhere in the body only hints at it. */
  sure: boolean;
  /** A notice that it was paid (automatically, by card): compared with other such notices only. */
  paid: boolean;
  /** The customer or account number the mail names; two contracts are never compared. */
  account: string | null;
}

export interface BillMail {
  /** The From header: "City Power" says the kind when the words do not. */
  from?: string;
  subject: string;
  body: string | null;
}

/** Characters of a body that are read, here and by the query that fetches earlier bills. */
export const BILL_BODY_CHARS = 10_000;
/** A bill has far fewer lines, and shorter ones; it bounds what a hostile mail costs. */
const MAX_LINES = 400;
const MAX_LINE_CHARS = 1_000;

const BILL_SUBJECT =
  /\b(?:e-?)?(?:bills?|invoices?|statements?|premiums?|contributions?|dues|rent)\b|\b(?:amount|payment)\s+due\b|\bmonthly\s+(?:fee|charge|payment)|청구|명세서|고지|요금|관리비|보험료|결제\s?예정|정기\s?결제|이용료|구독료|임대료|월세|인보이스|납입|납부|账单|帐单|费用单|结单|缴费|扣款|保险费|保费|房租|电费|水费|燃气费|话费|物业费|应缴/iu;
/** Paid already: the owner still wants to know why it was more. */
const PAID =
  /\breceipts?\b|\bpayment\s+(?:was\s+)?(?:received|confirm\w+|successful)|\bthank\s+you\s+for\s+your\s+payment|\b(?:has\s+been|was|is)\s+paid\b|\bpaid\s+(?:automatically|in\s+full|successfully|by\s+card)|\bauto-?pay\b|(?:납부|결제|수납|출금|이체)\s?(?:가\s?|이\s?)?(?:완료|되었|됐)|자동\s?(?:이체|납부|결제)|입금\s?확인|납부\s?확인|영수증|(?:缴费|支付|付款|扣款|扣费)成功|已(?:自动)?(?:缴|支付|扣)|自动扣(?:款|费)|收据/iu;
/** Taken from the account without the user: recurring by nature. */
const AUTOMATIC =
  /\b(?:paid|charged|collected)\s+automatically|\bauto-?pay\b|\bdirect\s+debit\b|자동\s?(?:이체|납부|결제)|자동으로\s?(?:결제|출금)|自动扣(?:款|费)/iu;
/** Returned, refused, offered or explained: a different kind of mail with the same words. */
const NOT_A_BILL =
  /\b(?:refund(?:ed|s)?|(?:payment|autopay|card)\s+(?:has\s+)?(?:failed|declined)|quotes?|estimates?|proposal|credit\s+note|orders?|disputes?|surveys?|pay\s?slips?|payroll|salary|how\s+to|tips|set\s+up|(?:year|annual)(?:ly)?|new\s+(?:rates?|prices?|tariffs?)|(?:rate|price|tariff)\s+(?:change|increase|update)s?|(?:bill|invoice)\s+(?:template|splitting))\b|환불|환급|실패|취소|견적|주문|급여|연봉|이의\s?(?:신청|제기)|요금제|요금\s?(?:인상|변경|개편|할인|제도)|절약|신청|연간|연회비|年度|年费|退款|失败|取消|订单|工资|报价|(?:电价|费率|资费)(?:调整|变更)/iu;

/** Money the user has, not money to pay. */
const HOLDINGS =
  /\b(?:savings|pension|retirement|401\(?k\)?|invest\w+|brokerage|portfolio|securities|(?:checking|deposit|current)\s+account)\b|예금|적금|연금|펀드|투자|증권\s?(?:계좌|잔고)|잔액\s?안내|存款|理财|基金|养老金|社保/iu;

const KINDS: [BillKind, RegExp][] = [
  [
    "electricity",
    /\belectric(?:ity|al)?\b|\bpower\s+(?:bill|company|usage)\b|전기\s?(?:요금|세|료)|전력|电费|电力|供电|用电/iu,
  ],
  ["heating", /\bheating\b|난방|온수|供暖|暖气|取暖/iu],
  [
    "gas",
    /\b(?:natural\s+)?gas\s+(?:bill|usage|service|supply|charges?|statement|invoice)\b|도시가스|가스\s?(?:요금|사용)|燃气|煤气|瓦斯|天然气/iu,
  ],
  [
    "water",
    /\bwater\s+(?:bill|usage|service|and|&|charges?|statement|invoice)\b|\bsewer(?:age)?\b|수도\s?(?:요금|사용)|상하?수도|水费|用水/iu,
  ],
  ["internet", /\b(?:internet|broadband|fib(?:er|re)|wi-?fi)\b|인터넷|초고속|宽带|宽频/iu],
  [
    "phone",
    /\b(?:mobile|phone|wireless|cell(?:ular)?|sim)\s+(?:bill|plan|service|number|charges?|usage|account|statement|invoice|line)s?\b|휴대폰|이동전화|통신\s?(?:요금|비)|모바일|话费|手机|月租|流动(?:电话|通信)?/iu,
  ],
  ["insurance", /\binsurance\b|\bpremium\b|보험|保险|保费|保单/iu],
  [
    "housing",
    /\b(?:rent|hoa|condo(?:minium)?|maintenance\s+(?:fees?|contributions?|charges?)|management\s+fund|service\s+charge)\b|관리비|임대료|월세|物业|房租/iu,
  ],
  [
    "card",
    /\b(?:credit\s+)?card\s+(?:statement|bill)\b|\bcard\s+ending\b|\bstatement\s+balance\b|카드\s?(?:대금|이용|명세|결제|청구)|카드\b|信用卡/iu,
  ],
  [
    "cloud",
    /\b(?:cloud|hosting|api|compute|server|usage-based)\b|클라우드|호스팅|서버|云(?:服务|计算|主机|账单)/iu,
  ],
  ["subscription", /\bsubscriptions?\b|\bmonthly\s+(?:plan|fee)\b|구독|이용료|订阅|会员费/iu],
];

const ACCOUNT =
  /(?:(?:고객|계약|납부자|전자\s?납부|명세|증권|회선|사용자|세대)\s?번호|\b(?:account|customer|policy|contract|meter|service|subscription)\s*(?:number|no\.?|id|#)|\b(?:account|card|line)\s+ending\s+(?:in|with)|户号|客户(?:编号|号)|用户(?:编号|号)|(?:账户|电话|手机|保单)号码?|卡号|尾号(?:为|是)?|카드\s?(?:번호|끝자리)|휴대폰\s?번호)\s*[:：#]?\s*(?:is\s+)?([0-9A-Z*•xX][0-9A-Z*•xX -]{2,24}[0-9A-Z*•xX])/giu;

/** The end of a card number: often only the card the bill is paid with. */
const CARD_END = /^(?:尾号|카드|\b(?:card|account|line)\s+ending)/iu;

function accountIn(text: string): string | null | undefined {
  const numbers = [...text.matchAll(ACCOUNT)]
    .map((match) => ({
      value: match[1].replace(/[\s-]/g, "").toUpperCase(),
      card: CARD_END.test(match[0]),
    }))
    .filter(({ value }) => /\d/.test(value));
  const own = numbers.filter(({ card }) => !card);
  const found = new Set((own.length > 0 ? own : numbers).map(({ value }) => value));
  // Several contracts in one mail: undefined, "do not compare".
  if (found.size > 1) return undefined;
  return [...found][0] ?? null;
}

/** A payment notice often gives its one amount without a label. */
function onlyAmountIn(text: string): Money | null {
  const amounts = findMoney(text);
  const [first] = amounts;
  if (!first || first.amount <= 0) return null;
  const same = amounts.every((m) => m.amount === first.amount && m.currency === first.currency);
  return same ? { amount: first.amount, currency: first.currency } : null;
}

/** Whether the subject alone can be a bill's: the cheap test before a body is read. */
export function isBillSubject(subject: string): boolean {
  const text = simplified(subject);
  return (BILL_SUBJECT.test(text) || PAID.test(text)) && !NOT_A_BILL.test(text);
}

/** Lines about an earlier payment, or how it is paid, do not say this one is paid. */
const EARLIER_PAYMENT =
  /\b(?:last|previous|prior|thank\w*)\b|전월|지난|직전|이전|上期|上月|上次|납부일|결제일|출금일|이체일/iu;
/** In the body "자동이체" and "autopay" name the way it is paid, not that it was. */
const METHOD =
  /\bauto-?pay\b|\bdirect\s+debit\b|자동\s?(?:이체|납부|결제)|自动扣(?:款|费)(?!成功)/giu;

/** In the body a receipt is as often one to keep or to send. */
const RECEIPT = /\breceipts?\b|영수증|收据/giu;

/** `total`: a line that names other amounts only speaks of another bill. */
function saysPaid(subject: string, head: string, total: Money | null): boolean {
  if (PAID.test(subject)) return true;
  return head.split("\n").some((line) => {
    if (EARLIER_PAYMENT.test(line) || !PAID.test(line.replace(METHOD, " ").replace(RECEIPT, " "))) {
      return false;
    }
    // "Payment received -$41.00": taken off this bill, so it is the last one's.
    if (total && /[-−–]\s?[$£€₩¥]?\s?\d[\d,.]*\s*$/u.test(line)) return false;
    const amounts = total ? findMoney(line) : [];
    return amounts.length === 0 || amounts.some(({ amount }) => amount === total?.amount);
  });
}

/** The mail's own words as every amount is read from them: bounded, Han simplified. */
export function billText(mail: Pick<BillMail, "subject" | "body">): string {
  const own = stripQuotedReply((mail.body ?? "").slice(0, BILL_BODY_CHARS))
    .split(/\r?\n/, MAX_LINES)
    .map((line) => line.slice(0, MAX_LINE_CHARS))
    .join("\n");
  return simplified(`${mail.subject}\n${own}`);
}

/**
 * `told`: the total the mail's own markup or the model names, already checked against
 * the mail's text. The markup's must agree with the total the rules read, when they read
 * one; the model's goes before it.
 * The model says besides that the bill comes back every month (`recurring`), which no
 * subject needs to say then.
 */
export interface ToldTotal extends Money {
  recurring: boolean;
}

export function readBill(mail: BillMail, told: ToldTotal | null = null): BillFacts | null {
  if (!isBillSubject(mail.subject) && !told?.recurring) return null;
  const subject = simplified(mail.subject);
  const text = billText(mail);
  const own = text.slice(subject.length + 1);
  const head = own.slice(0, 1_500);
  const from = simplified(mail.from ?? "");
  // "Keep enough in your savings account" in a bill the model knows as one is no statement.
  if (HOLDINGS.test(told?.recurring ? subject : `${subject}\n${head}`)) return null;
  const kindOf = (text: string) => KINDS.find(([, words]) => words.test(text))?.[0];
  const named =
    kindOf(subject) ??
    kindOf(from) ??
    (/\b(?:power|energy)\b/iu.test(from) ? "electricity" : undefined) ??
    (/\bgas\b|가스/iu.test(from) ? "gas" : undefined) ??
    (/通信|통신|텔레콤|电信|联通|\b(?:telecom|mobile|wireless)\b/iu.test(from)
      ? "phone"
      : undefined);
  const recurring = told?.recurring === true || AUTOMATIC.test(`${subject}\n${head}`);
  const kind = named ?? kindOf(head) ?? (recurring ? "automatic" : "other");
  // A "statement" of nobody knows what is as likely money the user has.
  if (kind === "other" && /\bstatements?\b/iu.test(subject)) return null;
  const read = billTotal(text) ?? (saysPaid(subject, head, null) ? onlyAmountIn(text) : null);
  // The model names the amount asked for; the mail's markup may mean another: then neither.
  const differ = told && read && (told.amount !== read.amount || told.currency !== read.currency);
  if (differ && !told.recurring) return null;
  const total = told ? { amount: told.amount, currency: told.currency } : read;
  const paid = saysPaid(subject, head, total);
  const account = accountIn(text);
  if (!total || account === undefined) return null;
  return { kind, sure: named !== undefined, ...total, account, paid };
}

// ── The mail's own reason ───────────────────────────────────────────────

const REASON_CHARS = 240;
const ROSE =
  /\b(?:increas\w+|rose|risen|higher|went\s+up|gone\s+up|more\s+than|raised|added|extra|additional|includes?|because|due\s+to)\b|늘어|늘었|증가|올라|올랐|인상|추가|포함|상승|때문|(?:으)?로\s?인해|增加|上涨|上调|高于|多用|包含|包括|因为|由于/iu;
const ABOUT =
  /\b(?:usage|used|consumption|kwh|therms?|gallons|rates?|tariff|price|charges?|fees?|balance|arrears|unpaid|roaming|overage|purchases?|premium|storage|seats?|users?|(?:extra|additional|new)\s+(?:line|device)s?)\b|사용량|사용하|단가|요금|미납|연체|로밍|초과|이용금액|보험료|할증|부가|난방|用电量|用水量|用气量|用量|电价|费率|欠费|漫游|超出|消费/iu;
/** Advice, a condition, the future, a denial or an instruction: not why this bill is higher. */
const NOT_A_REASON =
  /\b(?:if|unless|when|avoid|may|might|could|would|will|tips?|how\s+to|save|reduce|lower|decreas\w+|less|not|no|please|starting|from\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)|question|learn|visit|click|contact)\b|경우|하면|시에는|예정|다음\s?달|내년|방법|절약|줄|감소|않|없|주세요|주시기|바랍니다|문의|하십시오|如果|若|请|将|下月|明年|节约|减少|下降|没有|不|可能|[?？]/iu;
const NOTHING_OWED = /(?<![\d,.])0\s?(?:원|元)|[$₩€£¥]\s?0(?:\.00)?(?!\d|\.\d)/u;

/** The sentence in which the mail itself says why it is higher, word for word; null when none does. */
export function statedReason(body: string | null): string | null {
  const own = stripQuotedReply((body ?? "").slice(0, BILL_BODY_CHARS));
  const sentences = own
    .split(/\r?\n|(?<=[.!?])\s+(?=\S)|(?<=[。！？])/u)
    .map((part) => part.replace(/\s+/g, " ").trim());
  return (
    sentences.find(
      (sentence) =>
        sentence.length >= 8 &&
        sentence.length <= REASON_CHARS &&
        ROSE.test(sentence) &&
        ABOUT.test(sentence) &&
        !NOT_A_REASON.test(sentence) &&
        !NOTHING_OWED.test(sentence),
    ) ?? null
  );
}

// ── The comparison ──────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
/** Mail closer than this is about the same bill: a reminder, a corrected copy. */
const SAME_BILL_DAYS = 20;
/** Monthly or every two months; a longer gap means it is not the same rhythm. */
const MAX_GAP_DAYS = 70;
const LAST_MONTH_DAYS = 45;
const COMPARED = 3;
const MIN_EARLIER = 2;
/** Clearly higher: a fifth more than the highest of the compared bills. */
const CLEARLY = 1.2;
/** How much the bills of an unknown kind may differ and still be the same thing. */
const STEADY = 1.15;
/** And by an amount worth a look, in the bill's own money. */
const WORTH_A_LOOK: Record<string, number> = { KRW: 5_000, JPY: 500, CNY: 20, TWD: 100, HKD: 30 };
const WORTH_A_LOOK_ELSE = 5;

export interface DatedBill extends BillFacts {
  receivedAt: Date;
}

export interface BillComparison {
  currency: string;
  amount: number;
  /** More than the bill before. */
  more: number;
  /** The bill before came last month; else it is "last time". */
  lastMonth: boolean;
  /** The two or three bills before, newest first. */
  earlier: { amount: number; receivedAt: Date }[];
}

/** It came between two bills, and near neither: a bill of its own. */
const skipped = (at: number, before: number, after: number): boolean =>
  at - before >= SAME_BILL_DAYS * DAY_MS && after - at >= SAME_BILL_DAYS * DAY_MS;

/**
 * Null unless this bill is clearly higher than every one of the last two or three like
 * it. `unread`: when the sender's other bills came whose amount could not be read. One
 * between two compared bills means "last month" would name the wrong month: no line.
 */
export function compareBill(
  bill: DatedBill,
  others: readonly DatedBill[],
  unread: readonly Date[] = [],
): BillComparison | null {
  // A sender may announce a bill and later say it is paid: each is compared with its
  // like. Only where that gives nothing do both kinds count, as when the words changed.
  const like = others.filter(({ paid }) => paid === bill.paid);
  return (
    compareWith(bill, like, unread) ??
    (like.length < others.length ? compareWith(bill, others, unread) : null)
  );
}

function compareWith(
  bill: DatedBill,
  others: readonly DatedBill[],
  unread: readonly Date[] = [],
): BillComparison | null {
  const like = others
    .filter(
      (other) =>
        other.receivedAt < bill.receivedAt &&
        (other.kind === bill.kind || !other.sure || !bill.sure) &&
        other.currency === bill.currency &&
        other.account === bill.account,
    )
    .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
  const earlier: DatedBill[] = [];
  let after = bill.receivedAt.getTime();
  for (const other of like) {
    const gap = (after - other.receivedAt.getTime()) / DAY_MS;
    if (gap < SAME_BILL_DAYS) {
      // This bill was announced before with another amount: which one holds is not ours to say.
      if (earlier.length === 0 && other.amount !== bill.amount) return null;
      continue;
    }
    if (gap > MAX_GAP_DAYS) break;
    if (unread.some((at) => skipped(at.getTime(), other.receivedAt.getTime(), after))) return null;
    earlier.push(other);
    after = other.receivedAt.getTime();
    if (earlier.length === COMPARED) break;
  }
  if (earlier.length < MIN_EARLIER) return null;
  const more = bill.amount - earlier[0].amount;
  const amounts = earlier.map((other) => other.amount);
  const highest = Math.max(...amounts);
  // Invoices for different jobs differ: without a known kind only a steady row is a rhythm.
  const known = bill.kind !== "other" && earlier.every((other) => other.kind === bill.kind);
  if (!known && highest > Math.min(...amounts) * STEADY) return null;
  if (bill.amount < highest * CLEARLY) return null;
  if (bill.amount - highest < (WORTH_A_LOOK[bill.currency] ?? WORTH_A_LOOK_ELSE)) return null;
  const gap = (bill.receivedAt.getTime() - earlier[0].receivedAt.getTime()) / DAY_MS;
  return {
    currency: bill.currency,
    amount: bill.amount,
    // Cents, without the float's tail.
    more: Math.round(more * 100) / 100,
    lastMonth: gap <= LAST_MONTH_DAYS,
    earlier: earlier.map(({ amount, receivedAt }) => ({ amount, receivedAt })),
  };
}
