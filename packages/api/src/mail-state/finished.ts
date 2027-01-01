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
const PARCEL = "s59";
/** A payment went through: it settles what was to be paid, and no order or question. */
const PAID = "s38";
const TO_PAY = new Set(["s34", "s35", "s36", "s37", "s39", "s41"]);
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
/** To meet or to ring at the agreed hour is the appointment itself. */
const APPOINTMENT =
  /전화|연락|뵙|뵐|만나|\b(?:call|ring|meet|see) you\b|见面|見面|致电|致電|打给|打給/iu;

const left = (reason: string, state: "mine" | "waiting"): Finding => ({
  state,
  reason,
  ring: false,
});

export function checkFinished(settled: Settled, evidence: Evidence): Finding {
  if (settled.state !== "done" || OVER.has(settled.reason)) return settled;
  const { before, subject, body, at, timeZone, outsider } = evidence;
  const open = before !== null && (before.state === "mine" || before.state === "waiting");
  const keep = (): Finding => ({ ...(before as Standing), ring: false, keeps: true });

  if (settled.reason === PARCEL) {
    const text = `${subject}\n${body}`;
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
  if (ahead.some((one) => YOURS.test(one) && !THEIRS.test(one))) return left("left", "mine");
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
