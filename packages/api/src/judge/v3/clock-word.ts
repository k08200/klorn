/**
 * A deadline quoted as a single time word (policy v3.5): "下班前", "퇴근 전",
 * "今晚八点". It is too short to ground a fact by itself, so it only counts when
 * the model's minutes are a time the word can mean. A word not listed here
 * ("today", "Friday") says too little and is refused.
 */

import { normaliseForEvidence } from "./evidence.js";

const DAY = 24 * 60;
const at = (hour: number) => hour * 60;

/** Allowed due times in minutes since local midnight of the day of receipt. */
interface Window {
  readonly word: RegExp;
  readonly from: number;
  readonly to: number;
}
const WINDOWS: readonly Window[] = [
  {
    word: /^(?:今天)?下班(?:之)?前$|^(?:오늘 ?)?퇴근 ?전(?:까지|에)?$|^(?:by )?(?:eod|cob)$/,
    from: at(16),
    to: at(21),
  },
  {
    word: /^今晚(?:之?前|之?内)?$|^오늘 ?(?:밤|저녁)(?:까지|에)?$|^(?:by )?tonight$/,
    from: at(17),
    to: DAY,
  },
  {
    word: /^(?:今天)?中午(?:之?前)?$|^(?:오늘 ?)?정오(?:까지|에)?$|^(?:by )?noon$/,
    from: at(11),
    to: at(13),
  },
  {
    word: /^(?:明早|明天早上|明天上午)(?:之?前)?$|^내일 ?(?:아침|오전)(?:까지|에)?$/,
    from: DAY + at(6),
    to: DAY + at(12),
  },
];

const NOW_RE =
  /^(?:马上|馬上|立刻|立即|即刻|现在|現在|此刻|지금|지금 ?(?:바로|당장)|당장|즉시|right now|right away|immediately|asap)$/;
/** "Now" means within this many minutes. */
const NOW_MINUTES = 30;

const HAN_DIGITS = "零一二三四五六七八九十";
const CLOCK_RE =
  /^(今晚|今早|明早|明晚|上午|中午|下午|晚上|早上|오전|오후|저녁|밤)? ?(\d{1,2}|[一二两兩三四五六七八九十]{1,3}) ?(?:点|點|时|時|시)(?:钟|鐘)?(半|반)?(?:之?前|까지|에)?$/;
/** The model rounds; a clock time is met within this. */
const CLOCK_SLACK = 5;

function hourOf(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const digits = [...text.replace(/[两兩]/g, "二")].map((ch) => HAN_DIGITS.indexOf(ch));
  if (digits.length === 1) return digits[0];
  const [a, b, c] = digits;
  if (a === 10) return 10 + b;
  return b === 10 ? a * 10 + (c ?? 0) : Number.NaN;
}

function clockFits(m: RegExpExecArray, due: number): boolean {
  const [, part, hourText, half] = m;
  const hour = hourOf(hourText);
  if (!(hour >= 0 && hour <= 24)) return false;
  const minute = half ? 30 : 0;
  const morning = part !== undefined && /^(?:今早|明早|上午|早上|오전)$/.test(part);
  const evening = part !== undefined && /^(?:今晚|明晚|下午|晚上|오후|저녁|밤)$/.test(part);
  const hours = hour > 12 ? [hour] : [morning ? hour : hour + 12, evening ? hour + 12 : hour];
  const days = part?.startsWith("明") ? [DAY] : part?.startsWith("今") ? [0] : [0, DAY];
  return days.some((day) => hours.some((h) => Math.abs(day + at(h) + minute - due) <= CLOCK_SLACK));
}

/** "2026-12-10T14:05:00+09:00" → minutes since midnight there; null without a local offset. */
export function localMinuteOfDay(receivedLocal: string): number | null {
  const m = /T(\d{2}):(\d{2}).*[+-]\d{2}:?\d{2}$/.exec(receivedLocal);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Whether `minutes` after receipt is a time the quoted word can mean. */
export function clockWordFits(quote: string, minutes: number, minuteOfDay: number | null): boolean {
  const word = normaliseForEvidence(quote).replace(/[\s,.!?。，！？]+$/u, "");
  if (NOW_RE.test(word)) return minutes <= NOW_MINUTES;
  if (minuteOfDay === null) return false;
  const due = minuteOfDay + minutes;
  const clock = CLOCK_RE.exec(word);
  if (clock) return clockFits(clock, due);
  return WINDOWS.some((w) => w.word.test(word) && due >= w.from && due <= w.to);
}
