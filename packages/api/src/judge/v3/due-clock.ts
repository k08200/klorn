/**
 * Policy v3.7: a deadline whose words name a clock time is due at that time.
 *
 * The facts prompt says "today → 23:59" and has no rule for "by 5pm today", so
 * the model often answers 23:59 for it. The lane is the same either way, but
 * the page and the due reminders show the wrong hour. The prompt stays as it is
 * (changing it moves unrelated answers); the quoted words are read here instead,
 * with the ledger's own clock rules (pim/commitment-due.ts) plus Chinese ones.
 *
 * Only the hour of an end-of-day due changes, never its date, and only when the
 * quote leaves one reading: one clock time, one day, no other time zone, and the
 * clock belongs to the deadline ("by 5pm", "오후 6시까지", "today at 5pm"), not to
 * something else in the sentence ("by today for the 3pm meeting"). A time that
 * had passed when the mail came is left alone: it is more likely a misreading.
 */

import { duePartsOf } from "../../pim/commitment-due.js";
import type { FactsV1 } from "./facts-schema.js";

/** The model's end of day, in the offset it answered with. */
const END_OF_DAY_RE = /^(\d{4}-\d{2}-\d{2})T23:59(?::\d{2}(?:\.\d+)?)?([+-])(\d{2}):(\d{2})$/;

const HAN_NUMBER = "[一二三四五六七八九十两兩]{1,3}";
const ZH_CLOCK_RE = new RegExp(
  `(凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|今早|今晚|明早|明晚)? ?(\\d{1,2}|${HAN_NUMBER}) ?[点點时時](?!间|間|候|段)(?:钟|鐘|整)?(半|\\d{1,2}分)?`,
  "gu",
);
const ZH_COLON_RE =
  /(凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|今早|今晚|明早|明晚) ?(\d{1,2})[:：](\d{2})/gu;
const ZH_MORNING = new Set(["凌晨", "清晨", "早上", "上午", "今早", "明早"]);
const ZH_DAY_RE =
  /今天|今日|今晚|今早|当天|當天|明天|明日|明晚|明早|后天|後天|(?:下?(?:周|週|星期|礼拜|禮拜))[一二三四五六日天]|\d{1,2}月\d{1,2}[日号號]/gu;
/** Day words of the ledger's languages it does not read itself. */
const EXTRA_DAY_RE = /금일|명일|\btonight\b/giu;

/** A second zone, or a day's end, makes the clock something else than the due hour. */
const OTHER_READING_RE =
  /\b(?:UTC|GMT|[PMCE][SD]T|[PMCE]T|CEST|CET|BST|IST|KST|JST|SGT|HKT|EOD|COB)\b|\b(?:end|close) of (?:the )?(?:day|business)\b|(?:pacific|eastern|central|london|berlin) time|北京时间|北京時間|한국 ?시간|현지 ?시간|\b(?:in|within)(?: the)?(?: next)? (?:an?|\d+) ?(?:min|hour|hr)|within the hour/iu;

const BEFORE_CLOCK_RE =
  /(?:\b(?:by|before|until|till?|no later than|latest)|[~～])[\s,]*(?:at )?$/iu;
const AFTER_CLOCK_RE = /^ ?(?:까지|이?전|안에|之?前|以前|(?:at the )?(?:latest|sharp)\b)/iu;
/** What may stand between a day word and its clock: "today, at 5pm", "11/15(금) 오후 3시". */
const GAP_RE =
  /^[\s,，]*(?:[（(][^()（）]{1,5}[)）])?[\s,，]*(?:(?:at|by|before|until|on|에)\s*)?$/iu;

interface Span {
  start: number;
  end: number;
}
interface Clock extends Span {
  /** "HH:MM", or null when it cannot be read without guessing ("8시"). */
  value: string | null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

function hanNumber(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const digits = [...text.replace(/[两兩]/g, "二")].map((c) => "零一二三四五六七八九十".indexOf(c));
  if (digits.length === 1) return digits[0];
  if (digits[0] === 10) return 10 + digits[1];
  return digits[1] === 10 ? digits[0] * 10 + (digits[2] ?? 0) : Number.NaN;
}

function zhValue(part: string | undefined, hourText: string, minute: number): string | null {
  const hour = hanNumber(hourText);
  if (!(hour >= 0 && hour <= 23) || !(minute >= 0 && minute <= 59)) return null;
  if (hour > 12) return `${hour}:${pad2(minute)}`;
  if (part === undefined) return null;
  if (ZH_MORNING.has(part)) return `${pad2(hour % 12)}:${pad2(minute)}`;
  if (part === "中午") return `${pad2(hour < 11 ? hour + 12 : hour)}:${pad2(minute)}`;
  // "晚上十二点" is midnight: the end of the day, not noon.
  return hour === 12 ? null : `${hour + 12}:${pad2(minute)}`;
}

function zhClocks(quote: string): Clock[] {
  const spoken = [...quote.matchAll(ZH_CLOCK_RE)].map((m) => {
    const minute = m[3] === "半" ? 30 : Number.parseInt(m[3] ?? "0", 10);
    return { m, value: zhValue(m[1], m[2], minute) };
  });
  const digital = [...quote.matchAll(ZH_COLON_RE)].map((m) => ({
    m,
    value: zhValue(m[1], m[2], Number(m[3])),
  }));
  return [...spoken, ...digital].map(({ m, value }) => ({
    value,
    start: m.index,
    end: m.index + m[0].length,
  }));
}

const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

const spansOf = (quote: string, re: RegExp): Span[] =>
  [...quote.matchAll(re)].map((m) => ({ start: m.index, end: m.index + m[0].length }));

interface Reading {
  clocks: Clock[];
  days: Span[];
  /** Local dates the ledger's rules read from the quote. */
  dates: string[];
  /** A week or month, or a day the rules see but cannot settle. */
  unsettled: boolean;
}

function readQuote(quote: string, localReceipt: Date): Reading {
  const zh = zhClocks(quote);
  const clocks: Clock[] = [...zh];
  const days = [...spansOf(quote, ZH_DAY_RE), ...spansOf(quote, EXTRA_DAY_RE)];
  const dates: string[] = [];
  let unsettled = false;
  let from = 0;
  // The receipt is already shifted to the due's offset, so it is read as UTC.
  for (const part of duePartsOf(quote, { referenceDate: localReceipt, timeZone: "UTC" })) {
    const start = quote.indexOf(part.text, from);
    if (start < 0) continue;
    const span = { start, end: start + part.text.length };
    from = span.end;
    if (part.kind === "time") {
      if (!zh.some((c) => overlaps(c, span))) {
        clocks.push({ ...span, value: typeof part.value === "string" ? part.value : null });
      }
    } else if (part.kind === "day" && typeof part.value === "string") {
      if (!days.some((d) => overlaps(d, span))) days.push(span);
      dates.push(part.value);
    } else unsettled = true;
  }
  return { clocks, days, dates, unsettled };
}

/** Whether the clock is the deadline's: a deadline word beside it, or its day. */
function belongsToDeadline(quote: string, clock: Span, day: Span | undefined): boolean {
  if (BEFORE_CLOCK_RE.test(quote.slice(0, clock.start))) return true;
  if (AFTER_CLOCK_RE.test(quote.slice(clock.end))) return true;
  if (!day) return false;
  if (overlaps(day, clock)) return true;
  const gap =
    day.end <= clock.start ? quote.slice(day.end, clock.start) : quote.slice(clock.end, day.start);
  return GAP_RE.test(gap);
}

/** The due with the hour its quote names, or the due unchanged. */
export function dueAtStatedClock(due: string, quote: string, receivedAt: Date): string {
  const m = END_OF_DAY_RE.exec(due);
  if (!m || Number.isNaN(receivedAt.getTime()) || OTHER_READING_RE.test(quote)) return due;
  const [, date, sign, hours, minutes] = m;
  const offsetMs = (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) * 60_000;
  const read = readQuote(quote, new Date(receivedAt.getTime() + offsetMs));
  if (read.clocks.length !== 1 || read.days.length > 1 || read.unsettled) return due;
  const [clock] = read.clocks;
  if (clock.value === null || read.dates.some((d) => d !== date)) return due;
  if (!belongsToDeadline(quote, clock, read.days[0])) return due;
  const stated = `${date}T${clock.value}:00${sign}${hours}:${minutes}`;
  const at = Date.parse(stated);
  return at > receivedAt.getTime() && at < Date.parse(due) ? stated : due;
}

/** Every ask's due at the hour its own quote names. Returns new facts. */
export function readStatedClocks(facts: FactsV1, receivedAt: Date): FactsV1 {
  return {
    ...facts,
    asks: facts.asks.map((a) =>
      a.due === null ? a : { ...a, due: dueAtStatedClock(a.due, a.evidence, receivedAt) },
    ),
  };
}
