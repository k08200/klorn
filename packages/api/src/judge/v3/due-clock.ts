/**
 * What a mail lets Klorn say about the hour of a deadline.
 *
 * Two of the extractor's answers carry an hour nobody wrote:
 *  - the facts prompt says "today → 23:59", and the model gives that for "by
 *    5pm today" too;
 *  - the deadline question (due-refine.ts) is answered in minutes from receipt,
 *    which the model works out in its head: "tonight at eight", received 14:20,
 *    came back as 360 minutes, 20:20, nine times of nine.
 *
 * So code reads the clock time from the quoted words, with the ledger's own
 * rules (pim/commitment-due.ts) plus Chinese ones. `withStatedClock` puts that
 * hour in place of a day-end default or a minutes answer. `dueCertainty` says
 * how much of a due may be shown as a fact: the hour only when the sender's own
 * words give it, else the day, else nothing.
 *
 * A clock counts only when the words leave one reading: one clock time, one day,
 * no other time zone, not passed when the mail came, and belonging to the
 * deadline ("by 5pm", "오후 6시까지", "today at 5pm"), not to something else in the
 * sentence ("by today for the 3pm meeting").
 */

import { duePartsOf } from "../../pim/commitment-due.js";
import { localMinuteOfDay, offsetStringFor } from "../../time-zone.js";
import { stripQuotedReply } from "./due-refine.js";
import { buildEvidenceHaystack, occursInMail } from "./evidence.js";
import type { FactAsk, FactsV1 } from "./facts-schema.js";

const DAY_MS = 86_400_000;
const DAY_MINUTES = 24 * 60;
/** Without am/pm, an hour is the one people mean: 07:00 to 20:59, when only one of the two is. */
const WAKING_FROM = 7 * 60;
const WAKING_TO = 21 * 60;

const HAN_NUMBER = "[一二三四五六七八九十两兩]{1,3}";
const ZH_PART = "凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|今早|今晚|明早|明晚";
const ZH_CLOCK_RE = new RegExp(
  `(?:(${ZH_PART}) ?)?(\\d{1,2}|${HAN_NUMBER}) ?[点點时時](?!间|間|候|段)(?:钟|鐘|整)?(半|\\d{1,2}分)?`,
  "gu",
);
const ZH_COLON_RE = new RegExp(`(${ZH_PART}) ?(\\d{1,2})[:：](\\d{2})`, "gu");
const ZH_MORNING = new Set(["凌晨", "清晨", "早上", "上午", "今早", "明早"]);
const ZH_DAY_RE =
  /今天|今日|今晚|今早|当天|當天|明天|明日|明晚|明早|后天|後天|(?:下?(?:周|週|星期|礼拜|禮拜))[一二三四五六日天]|\d{1,2}月\d{1,2}[日号號]/gu;
/** Day words of the ledger's languages it does not read itself. */
const EXTRA_DAY_RE = /금일|명일|\btonight\b/giu;

/** A day's end or a duration beside the clock: the clock is not simply the due hour. */
const OTHER_READING_RE =
  /\b(?:EOD|COB)\b|\b(?:end|close) of (?:the )?(?:day|business)\b|\b(?:in|within)(?: the)?(?: next)? (?:an?|\d+) ?(?:min|hour|hr)|within the hour/iu;
/** A named time zone. Times are read in the mail's own offset, so any other zone stops the reading. */
const ZONE_RE =
  /\b(?:UTC|GMT|[PMCE][SD]T|[PMCE]T|CES?T|BST|IST|AES?T|AEDT|[KJ]ST|SGT|HKT)\b|\b(?:pacific|eastern|central|mountain|local|my|our|their|(?:new )?york|london|berlin|paris|tokyo|beijing|china|seoul|korean?|singapore|sydney|uk|us) time\b|(?:北京|当地|當地|首尔|首爾|纽约|紐約|伦敦|倫敦|新加坡|东京|東京|韩国|韓國|香港|美国|美國)(?:标准|標準)?(?:时间|時間)|(?:한국|현지|뉴욕|런던|도쿄|베이징|싱가포르|미국|중국|일본|서부|동부|태평양) ?시간/giu;
const ZONE_OFFSETS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:[KJ]ST|seoul|korea|tokyo|首尔|首爾|韩国|韓國|东京|東京|한국|도쿄|일본)/i, "+09:00"],
  [/^(?:SGT|HKT|beijing|china|singapore|北京|新加坡|香港|베이징|싱가포르|중국)/i, "+08:00"],
  [/^(?:UTC|GMT)/i, "+00:00"],
];

/** Whether the words name a time zone other than the one their times are read in. */
function namesOtherZone(words: string, offset: string): boolean {
  return [...words.matchAll(ZONE_RE)].some(
    ([zone]) => ZONE_OFFSETS.find(([name]) => name.test(zone))?.[1] !== offset,
  );
}

const BEFORE_CLOCK_RE =
  /(?:\b(?:by|before|until|till?|no later than|latest)|最晚|最迟|最遲|늦어도)[\s,]*(?:at )?$/iu;
const AFTER_CLOCK_RE = /^ ?(?:까지|이?전|之?前|以前|(?:at the )?(?:latest|sharp)\b)/iu;
/** What may stand between a day word and its clock: "today, at 5pm", "11/15(금) 오후 3시". */
const GAP_RE =
  /^[\s,，]*(?:[（(][^()（）]{1,5}[)）])?(?: ?\p{L}+ time)?[\s,，]*(?:(?:at|by|before|until|on|에)\s*)?$/iu;

interface Span {
  start: number;
  end: number;
}
/** `minutes` after midnight; `open` when morning or afternoon is not said (then under 12:00). */
interface Clock extends Span {
  minutes: number;
  open: boolean;
}
interface Day extends Span {
  date: string | null;
}
interface Reading {
  clocks: Clock[];
  days: Day[];
}

const dateKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function hanNumber(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const digits = [...text.replace(/[两兩]/g, "二")].map((c) => "零一二三四五六七八九十".indexOf(c));
  if (digits.length === 1) return digits[0];
  if (digits[0] === 10) return 10 + digits[1];
  return digits[1] === 10 ? digits[0] * 10 + (digits[2] ?? 0) : Number.NaN;
}

/** Null when the words name no hour of this day ("今晚十二点" is midnight). */
function zhClock(part: string | undefined, hourText: string, minute: number) {
  const hour = hanNumber(hourText);
  if (!(hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59)) return null;
  if (hour > 12) return { minutes: hour * 60 + minute, open: false };
  const base = (hour % 12) * 60 + minute;
  if (part === undefined) return { minutes: base, open: true };
  if (ZH_MORNING.has(part)) return { minutes: base, open: false };
  if (part === "中午")
    return { minutes: hour >= 11 ? hour * 60 + minute : base + 720, open: false };
  return hour === 12 && part !== "下午" ? null : { minutes: base + 720, open: false };
}

/** Undefined when a Chinese clock is there and names no hour that can be read. */
function zhClocks(quote: string): Clock[] | undefined {
  const spoken = [...quote.matchAll(ZH_CLOCK_RE)].map((m) => ({
    m,
    minute: m[3] === "半" ? 30 : Number.parseInt(m[3] ?? "0", 10),
  }));
  const digital = [...quote.matchAll(ZH_COLON_RE)].map((m) => ({ m, minute: Number(m[3]) }));
  const clocks: Clock[] = [];
  for (const { m, minute } of [...spoken, ...digital]) {
    const read = zhClock(m[1], m[2], minute);
    if (!read) return undefined;
    clocks.push({ ...read, start: m.index, end: m.index + m[0].length });
  }
  return clocks;
}

/** A clock part of the ledger's rules; null for a vague one ("this afternoon"). */
function ledgerClock(quote: string, span: Span, text: string, value: unknown): Clock | null {
  const digits = /(\d{1,2})(?::(\d{2}))?/.exec(text);
  if (!digits && !/noon|정오/i.test(text)) return null;
  // The ledger reads "7시" and leaves "반" (half past) behind.
  const half = /시$/.test(text) && /^ ?반(?![가-힣])|^ ?반까지/.test(quote.slice(span.end));
  const extra = half ? 30 : 0;
  const end = half ? quote.indexOf("반", span.end) + 1 : span.end;
  if (typeof value === "string") {
    const [h, m] = value.split(":").map(Number);
    return { start: span.start, end, minutes: h * 60 + m + extra, open: false };
  }
  if (!digits || Number(digits[1]) > 12) return null;
  const minutes = (Number(digits[1]) % 12) * 60 + Number(digits[2] ?? 0) + extra;
  return { start: span.start, end, minutes, open: true };
}

/** The date a Chinese day word names, counted from the local day of receipt. */
function zhDate(word: string, today: number): string | null {
  if (/^[今当當]/.test(word)) return dateKey(today);
  if (/^明/.test(word)) return dateKey(today + DAY_MS);
  if (/^[后後]/.test(word)) return dateKey(today + 2 * DAY_MS);
  const numeric = /^(\d{1,2})月(\d{1,2})/.exec(word);
  if (numeric) {
    const year = new Date(today).getUTCFullYear();
    const at = (y: number) => Date.UTC(y, Number(numeric[1]) - 1, Number(numeric[2]));
    return dateKey(at(year) < today ? at(year + 1) : at(year));
  }
  if (word.startsWith("下")) return null;
  const weekday = "日一二三四五六".indexOf(word.slice(-1).replace("天", "日"));
  // Said on that same weekday it may be today or a week away.
  const ahead = (weekday - new Date(today).getUTCDay() + 7) % 7;
  return ahead === 0 ? null : dateKey(today + ahead * DAY_MS);
}

const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

function wordDays(quote: string, today: number): Day[] {
  const zh = [...quote.matchAll(ZH_DAY_RE)].map((m) => ({ m, date: zhDate(m[0], today) }));
  const extra = [...quote.matchAll(EXTRA_DAY_RE)].map((m) => ({
    m,
    date: dateKey(m[0] === "명일" ? today + DAY_MS : today),
  }));
  return [...zh, ...extra].map(({ m, date }) => ({
    date,
    start: m.index,
    end: m.index + m[0].length,
  }));
}

/** The clocks and days the words name; null when a Chinese hour in them cannot be read. */
function readQuote(quote: string, localReceipt: Date): Reading | null {
  const zh = zhClocks(quote);
  if (!zh) return null;
  const today = Date.parse(`${dateKey(localReceipt.getTime())}T00:00:00Z`);
  const clocks = [...zh];
  const days = wordDays(quote, today);
  let from = 0;
  // The receipt is already shifted to the mail's offset, so it is read as UTC.
  for (const part of duePartsOf(quote, { referenceDate: localReceipt, timeZone: "UTC" })) {
    const start = quote.indexOf(part.text, from);
    if (start < 0) return null;
    const span = { start, end: start + part.text.length };
    from = span.end;
    if (part.kind === "time") {
      if (zh.some((c) => overlaps(c, span))) continue;
      const clock = ledgerClock(quote, span, part.text, part.value);
      if (clock) clocks.push(clock);
    } else if (part.kind === "day" && !days.some((d) => overlaps(d, span))) {
      days.push({ ...span, date: typeof part.value === "string" ? part.value : null });
    }
  }
  return { clocks, days };
}

/** "tonight at eight …, after eight it is too late": one clock, said twice. */
function oneClock(clocks: readonly Clock[]): Clock | null {
  const said = clocks.find((c) => !c.open) ?? clocks[0];
  if (!said) return null;
  const same = clocks.every((c) =>
    c.open ? c.minutes === said.minutes % 720 : c.minutes === said.minutes,
  );
  return same ? said : null;
}

/** Whether the day word stands beside the clock: "today at 5pm", "明天下午三点". */
function beside(quote: string, day: Span, clock: Span): boolean {
  if (overlaps(day, clock)) return true;
  const gap =
    day.end <= clock.start ? quote.slice(day.end, clock.start) : quote.slice(clock.end, day.start);
  return GAP_RE.test(gap);
}

/** The clock's own day, else the only day named; null when it is not clear which day is meant. */
function dayOf(quote: string, clocks: readonly Clock[], days: readonly Day[]) {
  const near = days.filter((d) => clocks.some((c) => beside(quote, d, c)));
  const [day] = near.length > 0 ? near : days;
  const clear = near.length === 1 || (near.length === 0 && days.length < 2);
  return clear ? { day, near: near.length === 1 } : null;
}

/** Whether a deadline word stands beside the clock: "by 5pm", "오후 6시까지", "八点前". */
const hasDeadlineWord = (quote: string, clock: Span) =>
  BEFORE_CLOCK_RE.test(quote.slice(0, clock.start)) || AFTER_CLOCK_RE.test(quote.slice(clock.end));

/** "Can we talk at 4:30?" names the meeting's hour; "come by 4:30" names a deadline. */
function setsClockDeadline(quote: string): boolean {
  const read = readQuote(quote, new Date(0));
  return read?.clocks.some((c) => hasDeadlineWord(quote, c)) ?? false;
}

/** The clock's minute of `date`, after `fromMinute`; null when two readings stay possible. */
function minuteOfDay(clock: Clock, fromMinute: number): number | null {
  const readings = (clock.open ? [clock.minutes, clock.minutes + 720] : [clock.minutes]).filter(
    (m) => m > fromMinute,
  );
  if (readings.length < 2) return readings[0] ?? null;
  const waking = readings.filter((m) => m >= WAKING_FROM && m < WAKING_TO);
  return waking.length === 1 ? waking[0] : null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** When the mail came, in the offset its times are read in. */
export interface MailClock {
  receivedAt: Date;
  /** "+09:00". */
  offset: string;
}

/** The offset of "2026-12-10T14:05:00+09:00"; null for one without. */
export function mailClock(receivedAt: Date, receivedLocal: string): MailClock | null {
  if (Number.isNaN(receivedAt.getTime())) return null;
  const offset = /([+-]\d{2}:\d{2}|Z)$/.exec(receivedLocal)?.[1];
  return offset ? { receivedAt, offset: offset === "Z" ? "+00:00" : offset } : null;
}

const offsetMs = (offset: string) =>
  (offset.startsWith("-") ? -1 : 1) *
  (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6))) *
  60_000;

/**
 * The deadline the quoted words state with a clock time, or null. `date`: the
 * day to take when they name none; one they do name must agree with it.
 */
function statedDue(quote: string, mail: MailClock, date: string | null): string | null {
  if (OTHER_READING_RE.test(quote) || namesOtherZone(quote, mail.offset)) return null;
  const local = mail.receivedAt.getTime() + offsetMs(mail.offset);
  const read = readQuote(quote, new Date(local));
  const clock = read && oneClock(read.clocks);
  const which = clock && dayOf(quote, read.clocks, read.days);
  if (!which || which.day?.date === null) return null;
  if (!which.near && !read.clocks.some((c) => hasDeadlineWord(quote, c))) return null;
  const { day } = which;
  const on = day?.date ?? date ?? dateKey(local);
  if (date !== null && on !== date) return null;
  const sinceMidnight = Math.floor((local - Date.parse(`${on}T00:00:00Z`)) / 60_000);
  const minute = minuteOfDay(clock, Math.max(sinceMidnight, -1));
  if (minute === null || minute >= DAY_MINUTES) return null;
  return `${on}T${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}:00${mail.offset}`;
}

export interface MailWords {
  subject: string;
  body: string;
}

/** What the sender wrote now: a zone named anywhere in it governs its times. */
const ownWords = (text: MailWords) => `${text.subject}\n${stripQuotedReply(text.body)}`;

const localDate = (due: string, mail: MailClock) =>
  dateKey(Date.parse(due) + offsetMs(mail.offset));

const isDayEnd = (due: string, mail: MailClock) =>
  new Date(Date.parse(due) + offsetMs(mail.offset)).toISOString().slice(11, 16) === "23:59";

/**
 * The ask with the hour its own words state, where the due is a day-end default
 * or came from a minutes answer. An hour the model read itself is never changed.
 */
export function withStatedClock(ask: FactAsk, mail: MailClock, text: MailWords): FactAsk {
  if (ask.due === null || namesOtherZone(ownWords(text), mail.offset)) return ask;
  if (ask.dueQuote !== undefined) {
    const stated = statedDue(ask.dueQuote, mail, null);
    const soon = stated !== null && Date.parse(stated) - mail.receivedAt.getTime() <= DAY_MS;
    return soon ? { ...ask, due: stated } : ask;
  }
  if (!isDayEnd(ask.due, mail)) return ask;
  const stated = statedDue(ask.evidence, mail, localDate(ask.due, mail));
  return stated === null ? ask : { ...ask, due: stated };
}

/** withStatedClock for every ask. Returns new facts. */
export function withStatedClocks(facts: FactsV1, mail: MailClock | null, text: MailWords): FactsV1 {
  if (!mail) return facts;
  return { ...facts, asks: facts.asks.map((a) => withStatedClock(a, mail, text)) };
}

/**
 * Whether stored words state the hour of a stored due, for screens that have
 * the quote and not the mail. Only the hour is compared: the day has its own
 * chip. `phrase`: the words are the deadline phrase itself ("오전 10시"), so
 * a clock in them needs no "by" beside it.
 */
export function wordsStateHour(
  words: string,
  due: Date,
  timeZone: string,
  options: { phrase?: boolean } = {},
): boolean {
  if (Number.isNaN(due.getTime())) return false;
  const offset = offsetStringFor(due, timeZone);
  if (OTHER_READING_RE.test(words) || namesOtherZone(words, offset)) return false;
  const read = readQuote(words, new Date(due.getTime() + offsetMs(offset)));
  const clock = read && oneClock(read.clocks);
  if (!clock) return false;
  // "8시까지" can be either eight: with no receipt time to settle it, no hour is claimed.
  if (minuteOfDay(clock, -1) !== localMinuteOfDay(due, timeZone)) return false;
  return (
    options.phrase === true ||
    read.clocks.some((c) => hasDeadlineWord(words, c) || read.days.some((d) => beside(words, d, c)))
  );
}

/** How much of a due may be shown as a fact: its hour, only its day, or neither. */
export type DueCertainty = "time" | "day" | "none";

const SENTENCE_SPLIT_RE = /\n+|(?<=[。！？!?])|(?<=\.)\s+(?=\p{Lu})/u;

/**
 * The hour counts only when the sender's own words, not a reply quoted below
 * them, state the very time the due has: in the ask's quote, or for a due the
 * model read itself, in any sentence of the mail. The day is the model's
 * reading, shown unless the words disagree with it, name another zone, or the
 * due was worked out from minutes.
 */
export function dueCertainty(ask: FactAsk, mail: MailClock | null, text: MailWords): DueCertainty {
  if (ask.due === null || !mail) return "none";
  const at = Date.parse(ask.due);
  const own = stripQuotedReply(text.body);
  const quote = ask.dueQuote ?? ask.evidence;
  // The deadline question only reads, and only quotes, what the sender wrote now.
  const inOwnWords =
    ask.dueQuote !== undefined || occursInMail(quote, buildEvidenceHaystack(text.subject, own));
  if (!inOwnWords) return "none";
  if (ask.kind === "attend" && !setsClockDeadline(quote)) return "none";
  const otherZone = namesOtherZone(ownWords(text), mail.offset);
  const states = (words: string) => {
    const stated = statedDue(words, mail, localDate(ask.due as string, mail));
    return stated !== null && Date.parse(stated) === at;
  };
  if (!otherZone && states(quote)) return "time";
  if (ask.dueQuote !== undefined || namesOtherZone(quote, mail.offset)) return "none";
  if (!otherZone && !isDayEnd(ask.due, mail)) {
    const sentences = [text.subject, ...own.split(SENTENCE_SPLIT_RE)];
    if (sentences.some((s) => s && states(s))) return "time";
  }
  return at > mail.receivedAt.getTime() ? "day" : "none";
}
