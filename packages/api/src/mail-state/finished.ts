/**
 * Whether a mail the model calls finished really ends its matter. `done` takes a matter out
 * of sight, so it needs evidence for it, and none against: nothing the user still has to do,
 * nothing the other side still owes, no day ahead on which either falls due. What is not
 * finished stays the user's, or waits for the other side. Code alone, after the model.
 */

import type { MailState } from "@klorn/contract";
import { addDaysToDateKey, localDateKey } from "../time-zone.js";
import { DELIVERED, NOT_DELIVERED } from "./certain.js";
import { leavesByItself, owesMoney, paidIn, TO_PAY } from "./money.js";
import { asksSomething, dayAhead, plainWords, promisesIn, sentencesOf } from "./own-words.js";
import { type PointsAnswer, standsIn, turnOf } from "./points.js";
import { isDoubt, type Settled } from "./settle.js";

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
  /** What the mail leaves open (points.ts); null when that was not read. */
  points?: PointsAnswer | null;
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

/**
 * A bill the user has to pay is theirs, also when the model took it for one that is debited:
 * "only to read" needs the words that the money leaves by itself.
 */
function checkPayment(settled: Settled, { subject, body }: Evidence): Finding {
  const text = `${subject}\n${body}`;
  return leavesByItself(text) ? settled : left("pay", "mine");
}

/** The state and the ring of a mail that was read: the points, the guards, then the last day. */
export function checkFinished(settled: Settled, evidence: Evidence): Finding {
  const finding = byPoints(settled, evidence);
  const acts = finding.state === "mine" && settled.state === "mine" && !isDoubt(settled.reason);
  return acts && !finding.ring && isPressing(settled.reason, evidence)
    ? { ...finding, ring: true }
    : finding;
}

const LAST_DAY =
  /까지|전에|이내|안에|안으로|\b(?:by|before|until|no later than|deadline|due)\b|[之以]?前|截止|[之以]内/iu;
/** Whether an appointment stands has to be said before it, without a last day in words. */
const STANDS = "s84";

/** It asks something of the user, and the last day it names is today or tomorrow. */
function isPressing(reason: string, { subject, body, at, timeZone, points }: Evidence): boolean {
  const text = `${subject}\n${plainWords(body)}`;
  const owes = points?.open.some(({ by }) => by === "owner");
  if (!owes && !asksSomething(text)) return false;
  const tomorrow = addDaysToDateKey(localDateKey(at, timeZone), 1);
  return sentencesOf(text).some((one) => {
    const names = (reason === STANDS || LAST_DAY.test(one)) && !THEIRS.test(one);
    const day = names ? dayAhead(one, at, timeZone) : null;
    return day !== null && localDateKey(day, timeZone) <= tomorrow;
  });
}

const UNDER_REVIEW = "s52";
const IS_REPLY = /^\s*(?:re|aw|sv|fwd?|회신|답장|전달|回复|回覆|答复|转发|轉發)\s*[:：]/iu;

/** A notice often says it in its subject alone; the subject of a reply is an older mail's. */
const saidInSubject = (points: PointsAnswer, { subject }: Evidence): boolean =>
  points.next === "nobody" &&
  points.open.length === 0 &&
  !IS_REPLY.test(subject) &&
  standsIn(points.words, subject);

const NOT_NEEDED =
  /\b(?:off the hook|never\s?mind|no (?:longer|need)|(?:don(?:'|’)?t|do not) (?:need|have to|bother)|already (?:have|got|found)|(?:got|have) (?:everything|all))\b|(?:않으셔도|안 하셔도|안 보내)|(?:필요|것)[은는이가도]?\s?없|이미\s?(?:있|받|구했|찾)|不用|不必|不需要|無需|无需|已(?:经|經)有/iu;

/**
 * Whoever was promised something gives it up. It takes both: the reading says so of every
 * point, and the mail says in its own words that it is not needed. Money is never given up so.
 */
const isReleased = (
  points: PointsAnswer,
  turn: ReturnType<typeof turnOf>,
  { before, outsider, body }: Evidence,
): boolean =>
  turn === "done" &&
  before?.state === "mine" &&
  before.reason === "promised" &&
  !outsider &&
  points.released &&
  NOT_NEEDED.test(plainWords(body)) &&
  !asksSomething(plainWords(body));

/** Not an answer yet, by the table: nothing was passed over. */
const NO_ANSWER_YET = new Set(["s7", "s12", "s17", "s19", "s25", "s40", "s52", "s59", "s76"]);
const CONFIRMS = "s2";

/**
 * The user asked, the other side answered something else, and announces nothing: a question
 * that is still open was passed over, and nobody works on it. It has to be asked again.
 */
function isPassedOver(settled: Settled, points: PointsAnswer, evidence: Evidence): boolean {
  const { before, outsider, body } = evidence;
  return (
    before?.state === "waiting" &&
    before.reason === "asked" &&
    !outsider &&
    settled.state !== "mine" &&
    !NO_ANSWER_YET.has(settled.reason) &&
    (points.closed > 0 || settled.reason === CONFIRMS) &&
    !sentencesOf(plainWords(body)).some(announces)
  );
}

/** What the points say, over the state the situation gave; then the guards of `done`. */
function byPoints(settled: Settled, evidence: Evidence): Finding {
  const { before, body, points, outsider } = evidence;
  const open = before?.state === "mine" || before?.state === "waiting";
  if (!points || settled.reason === "caution") return guard(settled, evidence, false);
  const turn = turnOf(points, body) ?? (saidInSubject(points, evidence) ? "done" : null);
  if (isReleased(points, turn, evidence)) return { state: "done", reason: "over", ring: false };
  if (turn === "waiting" && isPassedOver(settled, points, evidence)) return left("s6", "mine");
  // Finished by its situation, and something is left all the same.
  if (
    settled.state === "done" &&
    !OVER.has(settled.reason) &&
    (turn === "mine" || turn === "waiting")
  ) {
    return turn === "mine" ? left("left", "mine") : left("owed", "waiting");
  }
  if (!open || turn === null || outsider || turn === settled.state) {
    return guard(settled, evidence, turn === "done");
  }
  const own =
    before.state === "mine" && (before.reason === "promised" || owesMoney(before.reason, ""));
  if (turn === "mine") {
    const reason = before.state === "mine" ? "still" : "s79";
    return {
      state: "mine",
      reason: settled.state === "mine" ? settled.reason : reason,
      ring: settled.ring,
    };
  }
  // The mail itself asks for something: it is not over, and by its situation it may be the user's.
  const sure = settled.state === "mine" && !isDoubt(settled.reason);
  if (turn === "done" && asksSomething(plainWords(body))) return guard(settled, evidence, false);
  if (turn === "waiting" && sure) return settled;
  // Under review: every point may be answered, and the word they wait for is still to come.
  if (turn === "done" && settled.reason === UNDER_REVIEW) return settled;
  // What the user promised or has to pay does not pass to others by their word alone.
  if (own) return guard(settled, evidence, false);
  if (turn === "waiting") return left("owed", "waiting");
  return guard({ state: "done", reason: "over", ring: false }, evidence, true);
}

/** `sure`: the mail's own words say that nobody has anything left to do. */
function guard(settled: Settled, evidence: Evidence, sure: boolean): Finding {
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
  if (open && !sure && settled.reason === PAID && !paid && !TO_GET.has(before.reason))
    return keep();
  // A bill is settled by the money, not by kind words.
  const bill = before?.state === "mine" && before.reason === "pay";
  if (bill && settled.reason !== PAID && !paidIn(body)) return keep();
  // What the user promised is done when they did it, not when somebody thanks them for it.
  if (before?.state === "mine" && before.reason === "promised") return keep();

  const talk = TALK.has(settled.reason);
  const said = sentencesOf(plainWords(body));
  const sentences = talk ? said.filter((one) => !APPOINTMENT.test(one) && !COMING.test(one)) : said;
  const ahead = sentences.filter((one) => dayAhead(one, at, timeZone) !== null);
  if (ahead.some((one) => YOURS.test(one) && !THEIRS.test(one) && !NOTHING_LEFT.test(one)))
    return left("left", "mine");
  // The words say it is over: what only sounds like a question or a promise does not count.
  if (sure) return settled;
  if (talk && sentences.some(asksSomething)) return left("left", "mine");
  const owed = talk
    ? promisesIn(sentences.join("\n"))
    : ahead.filter((one) => THEIRS.test(one) && !HAPPENED.test(one));
  if (owed.length > 0) return left("owed", "waiting");
  if (
    !sure &&
    settled.reason === THANKS &&
    before?.state === "waiting" &&
    !ANSWERED.has(before.reason)
  ) {
    return keep();
  }
  return settled;
}

/** Waiting only for a word back on what the user wrote: thanks are that word. */
const ANSWERED = new Set(["sent", "wrote"]);

/** The first last day ahead that a mail gives the user for something; null when it gives none. */
export function lastDayIn(text: string, at: Date, timeZone: string): Date | null {
  const days = sentencesOf(plainWords(text)).flatMap((one) =>
    LAST_DAY.test(one) && !THEIRS.test(one) ? (dayAhead(one, at, timeZone) ?? []) : [],
  );
  return days.sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
}

/** The other side says that something is still to come, or that they will do something. */
const announces = (sentence: string): boolean =>
  THEIRS.test(sentence) || promisesIn(sentence).length > 0;

/**
 * The last day ahead on which the other side said something comes; null when it names none.
 * A day they promise something for goes before one the mail is only about.
 */
export function promisedDay(text: string, at: Date, timeZone: string): Date | null {
  const dated = sentencesOf(plainWords(text)).flatMap((one) => {
    const day = dayAhead(one, at, timeZone);
    return day ? [{ day, promised: announces(one) }] : [];
  });
  const promised = dated.filter((one) => one.promised);
  const days = (promised.length > 0 ? promised : dated).map(({ day }) => day.getTime());
  return days.length > 0 ? new Date(Math.max(...days)) : null;
}
