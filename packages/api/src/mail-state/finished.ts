/**
 * Whether a mail the model calls finished really ends its matter. `done` takes a matter out
 * of sight, so it needs evidence for it, and none against: nothing the user still has to do,
 * nothing the other side still owes, no day ahead on which either falls due. What is not
 * finished stays the user's, or waits for the other side. Code alone, after the model.
 */

import type { MailState } from "@klorn/contract";
import { DELIVERED, NOT_DELIVERED } from "./certain.js";
import { asksSomething, dayAhead, plainWords, promisesIn, sentencesOf } from "./own-words.js";
import type { Settled } from "./settle.js";

export interface Standing {
  state: MailState;
  reason: string;
}

export interface Evidence {
  /** Where the matter stood before this mail; null for a new one. */
  before: Standing | null;
  subject: string;
  body: string;
  at: Date;
  timeZone: string;
  /** It joined the matter by its number alone and comes from another company. */
  outsider: boolean;
}

/** A finding over the model's `done`; `keeps` leaves the matter as it stood. */
export type Finding = Settled & { keeps?: true };

/** One person's word to another: it can end one thing and open the next in the same breath. */
const TALK = new Set(["s2", "s11", "s15"]);
/** Over by itself, whatever else the mail says: a code, an offer, a time that has run out. */
const OVER = new Set(["s50", "s51", "s56", "s72", "s73"]);
/** The table says "done" here; an appointment stands in the calendar, whatever its day. */
export const endsByWord = (reason: string): boolean =>
  /^s\d+$/.test(reason) && !OVER.has(reason) && reason !== "s2";
const LEAVES = new Set(["s35", "s39"]);
const PARCEL = "s59";
const SHIPPING =
  /배송|택배|발송|출고|배달|주문|도착|\b(?:ship|deliver|parcel|package|tracking|courier|orders?\b)|物流|快递|快遞|包裹|发货|發貨|配送|订单|訂單|[货貨]/iu;
/** A payment went through: it settles what was to be paid, and no order or question. */
const PAID = "s38";
const TO_PAY = new Set(["pay", "s60", "s34", "s35", "s36", "s37", "s39", "s41"]);
/** Money that was to come back: it has. */
const TO_GET = new Set(["s40", "s61", "owed"]);
/** An answer to the user's own mail that only thanks; what they asked is still unanswered. */
const THANKS = "s11";

/** Where and when to come, in a mail that confirms an appointment: no errand of its own. */
const COMING =
  /오세요|오시면|와\s?주|들러|방문|\bcome\b|\bvisit\b|[请請]?(?:过来|過來|光临|光臨)/iu;
/** Something comes from the other side on that day. */
const THEIRS =
  /\b(?:we|i)(?:(?:'|’)ll| will| are going to)\b|\bwill (?:be|arrive|reach|get|receive|go|come)\b|드리겠|드릴|예정|입금|환불|도착|배송|发给|發給|寄给|寄給|退款|到账|到帳|送达|送達/iu;
/** It is done already, and the day it names is that of the deed. */
const HAPPENED =
  /(?:했|드렸|됐|되었|였|갔|왔)(?:습니다|어요|고|으며|는데)|\b(?:has|have|had|was|were) (?:been )?\w+(?:ed|nt|id)\b|已(?:经|經)?/iu;
/** The user is told to do something. */
const YOURS =
  /\b(?:reply|send|call|apply|submit|appeal|choose|sign|upload|tell|ask|contact|return|pay)\b|주세요|주시면|하시면|하셔야|제출|회신|신청|보내\s?주|[请請]|您(?:可以|需要)|[须須]|提交/iu;
/** "Nothing to sign", "no need to reply". */
const NOTHING_LEFT =
  /\b(?:nothing (?:more |else )?to|no need to|(?:don(?:'|’)?t|do not) (?:have|need) to)\b|(?:않으셔도|안 하셔도)|(?:필요|것)[은는이가도]?\s?없|无需|無需|不用|不必/iu;
/** To meet or to ring at the agreed hour is the appointment itself. */
const APPOINTMENT =
  /전화|연락|뵙|뵐|만나|\b(?:call|ring|meet|see) you\b|见面|見面|致电|致電|打给|打給/iu;

const left = (reason: string, state: "mine" | "waiting"): Finding => ({
  state,
  reason,
  ring: false,
});

/** Money that leaves by itself: nobody has to pay it. */
const BY_ITSELF =
  /자동\s?(?:이체|결제|납부|출금|청구|갱신|충전)|(?:출금|인출|이체|결제)(?:될|됩니다|돼요|\s?(?:예정|일|계좌|카드))|\bauto(?:matic(?:ally)?|-?pay|-?renew\w*)\b|\b(?:direct debit|(?:will|going to) be (?:charged|debited|taken|deducted|collected|withdrawn|billed)|we(?:(?:'|’)ll| will) (?:charge|debit|take|collect))\b|自动|自動|扣款|扣费|扣費|代扣/iu;
/** The user is the one who pays, by a day or else. */
const TO_BE_PAID =
  /(?:까지|기한|마감)[^.!?\n]{0,30}(?:결제|입금|납부|송금|이체)(?:해|하)|(?:결제|입금|납부|송금)(?:해\s?주|하셔야|하시면|되지\s?않|하지\s?않)|납부\s?기한|미납|\b(?:payment (?:is )?due|amount due|due (?:date|by|on|upon)|please (?:pay|remit)|pay (?:online|by|before|at|within|now|via)|(?:unless|until) (?:you pay|paid|payment))\b|[请請](?:于|於|在)?[^。！？\n]{0,20}(?:缴|繳|付款|支付|汇款|匯款|转账|轉帳)|(?:缴费|繳費|付款|缴纳|繳納)(?:期限|截止)|逾期/iu;

/**
 * A bill the user has to pay is theirs, also when the model took it for one that is debited:
 * "only to read" needs the words that the money leaves by itself.
 */
function checkPayment(settled: Settled, { subject, body }: Evidence): Finding {
  const text = `${subject}\n${body}`;
  return BY_ITSELF.test(text) && !TO_BE_PAID.test(text) ? settled : left("pay", "mine");
}

export function checkFinished(settled: Settled, evidence: Evidence): Finding {
  if (settled.state === "see" && LEAVES.has(settled.reason)) return checkPayment(settled, evidence);
  if (settled.state !== "done" || OVER.has(settled.reason)) return settled;
  const { before, subject, body, at, timeZone, outsider } = evidence;
  const open = before !== null && (before.state === "mine" || before.state === "waiting");
  const keep = (): Finding => ({ ...(before as Standing), ring: false, keeps: true });

  const text = `${subject}\n${body}`;
  // A bus or a room that is booked is no parcel: then what follows decides.
  if (settled.reason === PARCEL && SHIPPING.test(text)) {
    return DELIVERED.test(text) && !NOT_DELIVERED.test(text) ? settled : left(PARCEL, "waiting");
  }
  // A receipt comes from whoever took the money, so it may close a bill of somebody else.
  const paid = settled.reason === PAID && before !== null && TO_PAY.has(before.reason);
  if (open && outsider && !paid) return keep();
  if (open && settled.reason === PAID && !paid && !TO_GET.has(before.reason)) return keep();
  // What the user promised is done when they did it, not when somebody thanks them for it.
  if (before?.state === "mine" && before.reason === "promised") return keep();

  const talk = TALK.has(settled.reason);
  const said = sentencesOf(plainWords(body));
  const sentences = talk ? said.filter((one) => !APPOINTMENT.test(one) && !COMING.test(one)) : said;
  const ahead = sentences.filter((one) => dayAhead(one, at, timeZone) !== null);
  if (ahead.some((one) => YOURS.test(one) && !THEIRS.test(one) && !NOTHING_LEFT.test(one)))
    return left("left", "mine");
  if (talk && sentences.some(asksSomething)) return left("left", "mine");
  const owed = talk
    ? promisesIn(sentences.join("\n"))
    : ahead.filter((one) => THEIRS.test(one) && !HAPPENED.test(one));
  if (owed.length > 0) return left("owed", "waiting");
  if (settled.reason === THANKS && before?.state === "waiting" && !ANSWERED.has(before.reason)) {
    return keep();
  }
  return settled;
}

/** Waiting only for a word back on what the user wrote: thanks are that word. */
const ANSWERED = new Set(["sent", "wrote"]);

/** The last day ahead on which the other side said something comes; null when it names none. */
export function promisedDay(text: string, at: Date, timeZone: string): Date | null {
  const days = sentencesOf(plainWords(text)).flatMap((one) => dayAhead(one, at, timeZone) ?? []);
  return days.sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
}
