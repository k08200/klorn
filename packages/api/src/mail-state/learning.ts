/**
 * How the four states become each person's own. Pure: what the person did goes in, where their
 * next mail belongs comes out, with the reason (learned.ts reads and writes the rows).
 *
 * One move is enough. When it was wrong it does not stop, it learns what it had missed: the last
 * word at the nearest point holds, and a sign that parts the mails it had right from the one it
 * had wrong (asks something, names money, names a day, comes from somebody the person writes to)
 * makes two rules of one. What holds at one sender says nothing of the others, until it was seen
 * at the same company twice, or at three companies. "Done" takes twice as much.
 *
 * A no to what was learned stops it for good: it never starts by itself again.
 *
 * What nothing here moves: a warning, mail that rings, `waiting` (a fact: who wrote last), and a
 * matter that is still open with the person. Mail about safety or money never leaves sight, and
 * mail of somebody the person writes to goes to `see` only by their own word about that person.
 */

import type { MailState } from "@klorn/contract";
import { ownedDomain, SHARED_MAIL_HOSTS } from "../mail/mail-caution.js";
import type { SenderCheck } from "./settle.js";

export const SIGNS = ["asks", "money", "day", "knows"] as const;
export type Sign = (typeof SIGNS)[number];
export type Signs = Readonly<Record<Sign, boolean>>;

export interface Lesson {
  at: number;
  address: string;
  /** The situation ("s79"), or "unsure" for mail that could not be decided. */
  kind: string;
  signs: Signs;
  state: MailState;
}

export interface JudgedMail {
  address: string;
  kind: string;
  /** What the common standard says. */
  state: MailState;
  signs: Signs;
  senderCheck: SenderCheck;
  ring: boolean;
  /** An earlier mail of this matter is still the person's to do. */
  open: boolean;
  /** A sign-in code, a changed bank account, or an address made to look like a known one. */
  guarded: boolean;
}

export type Level = "address" | "company" | "everybody";
/** The user's no to what was learned, at the sender, the company or for everybody. */
export interface Stop {
  level: Level;
  address: string;
  kind: string;
  state: MailState;
}

export interface Learned {
  state: "mine" | "see" | "done";
  level: Level;
  /** The sign that made the difference, when the moves of this kind went both ways. */
  sign: Sign | null;
}

const ASKS =
  /[?？]|\b(?:please|could you|can you|let (?:me|us) know|reply|confirm|sign|approve)\b|주세요|주시|부탁|바랍니다|회신|확인해|승인|서명|请|麻烦|回复|確認|确认|签/iu;
const MONEY =
  /(?:[$€£¥₩]|\b(?:usd|eur|gbp|krw)\b) ?\d|\d[\d,.]* ?(?:원|元|dollars?|euros?|won|만 ?원)/iu;
const DAY =
  /\b(?:today|tonight|tomorrow|by (?:mon|tues|wednes|thurs|fri|satur|sun)day|deadline|due)\b|\b\d{1,2} ?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b|오늘|내일|까지|마감|\d{1,2}월 ?\d{1,2}일|今天|明天|截止|之前|\d{1,2}月\d{1,2}[日号]/iu;
const HEAD = 4_000;

export function signsOf(subject: string, body: string, knows: boolean): Signs {
  const text = `${subject}\n${body.slice(0, HEAD)}`;
  return { asks: ASKS.test(text), money: MONEY.test(text), day: DAY.test(text), knows };
}

/** Kinds a move teaches. The others are warnings, or say what the person did themselves. */
export const teaches = (kind: string): boolean => /^s\d+$/.test(kind) || kind === "unsure";

/** Something is lost when nobody looks: safety, money, a last day, a code nobody asked for. */
const NEVER_HIDDEN = new Set(
  [3, 21, 22, 24, 26, 34, 36, 37, 41, 45, 47, 48, 49, 60, 63, 71, 80, 82].map((id) => `s${id}`),
);
const RANK: Readonly<Record<string, number>> = { mine: 2, see: 1, done: 0 };
const HALF_LIFE_MS = 180 * 86_400_000;

/** The company behind an address; an address at a shared host stands for itself. */
export function companyOf(address: string): string {
  const domain = ownedDomain(address.slice(address.lastIndexOf("@") + 1));
  return !domain || SHARED_MAIL_HOSTS.has(domain) ? address : domain;
}

const statesOf = (lessons: readonly Lesson[]) => new Set(lessons.map(({ state }) => state)).size;

/** The sign that splits the lessons into two groups that each say one thing. */
function parted(lessons: readonly Lesson[], signs: Signs): { sign: Sign; group: Lesson[] } | null {
  if (statesOf(lessons) < 2) return null;
  for (const sign of SIGNS) {
    const yes = lessons.filter((one) => one.signs[sign]);
    const no = lessons.filter((one) => !one.signs[sign]);
    if (yes.length > 0 && no.length > 0 && statesOf(yes) === 1 && statesOf(no) === 1) {
      return { sign, group: signs[sign] ? yes : no };
    }
  }
  return null;
}

/** How much must speak for it at a point, and at how many companies. */
const POINTS = [
  { level: "address", need: 1, houses: 1 },
  { level: "company", need: 2, houses: 1 },
  { level: "everybody", need: 3, houses: 3 },
] as const;
/** "Done" is the quietest: it takes twice as much as any other place. */
const weightOf = (state: MailState): number => (state === "done" ? 2 : 1);
const WIDTH: Readonly<Record<Level, number>> = { address: 0, company: 1, everybody: 2 };

/** Whether a no of the user's stands against this state for this mail at this point. */
const stopped = (
  stops: readonly Stop[],
  mail: { address: string; kind: string },
  state: MailState,
  level: Level,
): boolean =>
  stops.some(
    (stop) =>
      stop.kind === mail.kind &&
      stop.state === state &&
      WIDTH[stop.level] <= WIDTH[level] &&
      (stop.level === "everybody" ||
        (stop.level === "address"
          ? stop.address === mail.address
          : companyOf(stop.address) === companyOf(mail.address))),
  );

/** The lessons that still count: none the user has said no to at its own sender. */
export const standing = <T extends Lesson>(lessons: readonly T[], stops: readonly Stop[]): T[] =>
  lessons.filter((one) => !stopped(stops, one, one.state, "address"));

function saysAt(
  point: (typeof POINTS)[number],
  lessons: readonly Lesson[],
  mail: JudgedMail,
  now: number,
): (Learned & { sure: boolean; group: Lesson[] }) | null {
  const here = lessons.filter((one) =>
    point.level === "address"
      ? one.address === mail.address
      : point.level === "company"
        ? companyOf(one.address) === companyOf(mail.address)
        : true,
  );
  const split = parted(here, mail.signs);
  const group = split?.group ?? here;
  const last = group.at(-1);
  if (!last) return null;
  const sure = statesOf(group) === 1;
  // At a company or for everybody, moves that go both ways say nothing.
  if (!sure && point.level !== "address") return null;
  const need = point.need * weightOf(last.state);
  if (group.length < need) return null;
  if (new Set(group.map(({ address }) => companyOf(address))).size < point.houses) return null;
  const weight = group
    .filter(({ state }) => state === last.state)
    .reduce((sum, { at }) => sum + 0.5 ** ((now - at) / HALF_LIFE_MS), 0);
  if (weight < need / 4) return null;
  return {
    state: last.state as Learned["state"],
    level: point.level,
    sign: split?.sign ?? null,
    sure,
    group,
  };
}

/** Whether what was learned may take this mail further out of sight than the standard has it. */
function mayQuiet(mail: JudgedMail, found: NonNullable<ReturnType<typeof saysAt>>): boolean {
  if (mail.open || mail.guarded || NEVER_HIDDEN.has(mail.kind)) return false;
  if (mail.signs.knows && (found.level !== "address" || found.state === "done")) return false;
  // As settle.ts: nothing of a sender that was not checked is finished.
  if (found.state === "done" && mail.senderCheck !== "pass") return false;
  const same = found.group.filter(({ state }) => state === found.state);
  const need = (mail.kind === "unsure" ? 2 : 1) * weightOf(found.state);
  const lastTwo = found.group.slice(-2).every(({ state }) => state === found.state);
  if (same.length < need || (!found.sure && !lastTwo)) return false;
  // It asks, names money or a day, and none of the mails moved before did: not the same mail.
  return (["asks", "money", "day"] as const).every(
    (sign) => !mail.signs[sign] || same.some(({ signs }) => signs[sign]),
  );
}

/** Where this person's own moves put a mail; null when the common standard holds. */
export function learnedFor(
  mail: JudgedMail,
  lessons: readonly Lesson[],
  now: number,
  stops: readonly Stop[] = [],
): Learned | null {
  if (!teaches(mail.kind) || mail.senderCheck === "fail") return null;
  if (mail.ring || mail.state === "waiting") return null;
  const own = standing(lessons, stops)
    .filter(
      ({ kind, state, at }) =>
        kind === mail.kind &&
        at <= now &&
        state !== "waiting" &&
        // Closing what was theirs to do says that it was done, not that it was nothing to do.
        !(state === "done" && mail.state === "mine"),
    )
    .sort((a, b) => a.at - b.at);
  // Mail that could not be decided is alike only when it comes from the same address.
  const points = mail.kind === "unsure" ? POINTS.slice(0, 1) : POINTS;
  for (const point of points) {
    const found = saysAt(point, own, mail, now);
    if (!found || stopped(stops, mail, found.state, point.level)) continue;
    if (found.state === mail.state) return null;
    if (RANK[found.state] < RANK[mail.state] && !mayQuiet(mail, found)) return null;
    return { state: found.state, level: found.level, sign: found.sign };
  }
  return null;
}

/** At most this many questions a day; the rest stays in the list without a sound. */
export const ASKS_A_DAY = 3;

/** Which doubtful mails to ask about: one per sender, the sender with most of them first. */
export function toAsk<T extends { address: string }>(
  doubtful: readonly T[],
  askedToday: number,
): T[] {
  const bySender = new Map<string, T[]>();
  for (const mail of doubtful) {
    bySender.set(mail.address, [...(bySender.get(mail.address) ?? []), mail]);
  }
  return [...bySender.values()]
    .sort((a, b) => b.length - a.length)
    .flatMap(([first]) => (first ? [first] : []))
    .slice(0, Math.max(0, ASKS_A_DAY - askedToday));
}

/** The signs in one number, as a lesson keeps them. */
export const packSigns = (signs: Signs): number =>
  SIGNS.reduce((sum, sign, i) => sum + (signs[sign] ? 2 ** i : 0), 0);

export const unpackSigns = (packed: number): Signs =>
  Object.fromEntries(SIGNS.map((sign, i) => [sign, (packed & (2 ** i)) !== 0])) as Record<
    Sign,
    boolean
  >;

const LEVEL_LETTER = { address: "a", company: "c", everybody: "e" } as const;
const SIGN_LETTER = { asks: "q", money: "m", day: "d", knows: "k" } as const;

/** The reason of a learned state. It keeps the kind, so that a correction teaches about it too. */
export const learnedReason = ({ level, sign }: Learned, kind: string): string =>
  `learned:${LEVEL_LETTER[level]}${sign ? SIGN_LETTER[sign] : ""}:${kind}`;

export function parseLearnedReason(
  reason: string,
): { level: Level; sign: Sign | null; kind: string } | null {
  const [, level, sign, kind] = reason.match(/^learned:([ace])([qmdk]?):(s\d+|unsure)$/) ?? [];
  if (!level || !kind) return null;
  const named = <T extends string>(letters: Record<T, string>, letter: string) =>
    (Object.keys(letters) as T[]).find((name) => letters[name] === letter) ?? null;
  return {
    level: named(LEVEL_LETTER, level) as Level,
    sign: sign ? named(SIGN_LETTER, sign) : null,
    kind,
  };
}

/** Not read, or read as finished while something in the mail speaks against it. */
const DOUBTS = new Set(["unread", "left", "doubt"]);

/** The situation behind a reason, learned or not. */
export const kindOf = (reason: string): string =>
  parseLearnedReason(reason)?.kind ?? (DOUBTS.has(reason) ? "unsure" : reason);
