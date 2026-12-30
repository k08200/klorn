/**
 * Chinese deadline wording, simplified and traditional. Chinese writes no
 * spaces, so what a character run means is settled by its neighbours: "周一" is
 * Monday but not in "一周一次", "3号" a day but not in "3号楼", "三点" three
 * o'clock but not in "三点建议", and "三天前" is the past while "三点前" is a
 * deadline.
 */

import {
  dayInMonth,
  dayOfWeek,
  endOfMonth,
  endOfNamedMonth,
  endOfWeek,
  endOfYear,
  plusDays,
  upcomingDayOfMonth,
  upcomingWeekday,
} from "./commitment-due-calendar.js";
import {
  type DueRule,
  END_OF_DAY,
  END_OF_MORNING,
  hhmm,
  isAfternoonHour,
  monthDay,
  never,
  spanMs,
} from "./commitment-due-rule-kit.js";

const HAN = "[零〇一二三四五六七八九十两兩]";
const WEEK = "(?:周|週|星期|礼拜|禮拜)";
/**
 * A one- or two-digit number, in digits or in characters ("15", "十五", "二十五").
 * The 五 of "周五三点" is the weekday's, not the number's.
 */
const NUM = `(?:(?<!\\d)\\d{1,2}(?!\\d)|(?<!${WEEK})(?<!(?<!${WEEK})${HAN})${HAN}{1,3}(?!${HAN}))`;
const THIS = "(?:本|这个?|這個?)";
const NEXT = "下个?|下個";
/** "before", as in a deadline — not 前台 (front desk), 前后 (around), 前面 (in front). */
const BEFORE = "(?:之前|以前|前(?![台臺后後往面方者期提端]))";
/** 周日程 is a week's schedule and 周日常 its routine, not a Sunday. */
const WEEKDAY = `${WEEK}([一二三四五六日天])(?!(?<=一)[直共样樣定致些]|[程常报報志誌期]|次|\\d*[个個])`;

const MORNING = "凌晨|清晨|清早|早上|早晨|上午";
const EVENING = "傍晚|晚上|晚间|晚間|夜里|夜裡";
/** The 早 / 晚 left by 今早, 明晚 … whose 今 / 明 the day rule takes. */
const SHORT_PART = "(?<=[今明])[早晚]";
const PART = `${MORNING}|[中正]午|下午|${EVENING}|${SHORT_PART}`;
/** Not a clock: 三点建议 is matched by no deadline word, 时间 / 时候 are "time". */
const HOUR_MARK = "(?:[点點](?![评評击擊赞讚心])|[时時](?![间間候段限期代]))";
const MINUTES = `(?:钟|鐘|整)?(?:(半)|([一三])刻|(${NUM})分?)?`;

export function hanNumber(text: string | undefined): number {
  if (text === undefined) return Number.NaN;
  if (/^\d+$/.test(text)) return Number(text);
  const digits = [...text.replace(/[两兩]/g, "二").replace(/〇/g, "零")].map((c) =>
    "零一二三四五六七八九十".indexOf(c),
  );
  if (digits.length === 1) return digits[0];
  if (digits[0] === 0) return digits.length === 2 ? digits[1] : Number.NaN;
  if (digits[0] === 10) return digits.length === 2 ? 10 + digits[1] : Number.NaN;
  return digits[1] === 10 ? digits[0] * 10 + (digits[2] ?? 0) : Number.NaN;
}

/** Hour → "HH:MM". Twelve at night is the end of that day; 0点 may be either end: null. */
function clock(part: string | undefined, hour: number, minute: number): string | null {
  if (hour === 24) return minute === 0 ? END_OF_DAY : null;
  if (!(hour >= 1 && hour <= 23)) return null;
  if (hour > 12) return hhmm(hour, minute);
  if (part === undefined) return null;
  if (/^[中正]午$/.test(part))
    return hour >= 11 ? hhmm(hour, minute) : hour <= 2 ? hhmm(hour + 12, minute) : null;
  if (part === "下午") return hhmm(hour === 12 ? 12 : hour + 12, minute);
  if (part === "凌晨") return hour <= 6 ? hhmm(hour, minute) : null;
  if (/早|晨|上午/.test(part)) return hour <= 11 ? hhmm(hour, minute) : null;
  if (hour === 12) return minute === 0 ? END_OF_DAY : null;
  return hour >= 5 ? hhmm(hour + 12, minute) : null;
}

function minuteOf(half?: string, quarter?: string, minutes?: string): number {
  if (half) return 30;
  if (quarter) return quarter === "一" ? 15 : 45;
  return minutes === undefined ? 0 : hanNumber(minutes);
}

function dayInNumberedMonth(now: Parameters<typeof monthDay>[0], m: RegExpMatchArray) {
  return monthDay(now, hanNumber(m[2]), hanNumber(m[3]), m[1]);
}

const DOW = (char: string) => "日一二三四五六".indexOf(char === "天" ? "日" : char);

/** A rule for patterns built from the pieces above. */
const re = (pattern: string) => new RegExp(pattern, "gu");

export const ZH_RULES: DueRule[] = [
  {
    // Past and recurring days are never a deadline: 昨天, 上周五, 三天前, 每周一.
    // 当天 is the day of something else the mail names.
    kind: "day",
    re: re(
      [
        "昨[天日晚]|前天|[当當][天日晚]",
        `上上?(?:个|個)?(?:${WEEK}[一二三四五六日天末]?|月(?:底|末|初)?(?:${NUM}[日号號])?)`,
        `每(?:个|個)?(?:[天日月年]|${WEEK}[一二三四五六日天末]?|工作日)`,
        `(?:\\d{1,3}|${HAN}{1,3}|[几幾数數半])\\s*(?:个|個)?\\s*(?:小时|小時|钟头|鐘頭|天|${WEEK}|月|年)(?:之前|以前|前)`,
        `(?:[一两兩二三四五六]|\\d)\\s*${WEEK}[一二三]次`,
      ].join("|"),
    ),
    standalone: false,
    resolve: never,
  },
  {
    kind: "day",
    re: re("今(?:天|日(?!头|頭)|(?=[早晚晨]))"),
    resolve: (_m, now) => plusDays(now, 0),
  },
  {
    kind: "day",
    re: re("[聽听]日(?![语語])|明(?:天|日|(?=[早晚晨](?![年])))"),
    resolve: (_m, now) => plusDays(now, 1),
  },
  {
    kind: "day",
    re: re("(大)?[后後]天"),
    resolve: (m, now) => plusDays(now, m[1] ? 3 : 2),
  },
  {
    kind: "day",
    re: re(`(${THIS}|下下?(?:个|個)?)${WEEKDAY}`),
    resolve: (m, now) => {
      const day = dayOfWeek(now, DOW(m[2]), weeksAhead(m[1]));
      return day >= now.dateKey ? day : null;
    },
  },
  {
    // 一周一次 / 两周一次 are frequencies.
    kind: "day",
    re: re(`(?<![一二两兩三四五六七八九十几幾数數半\\d上下每本这這个個])${WEEKDAY}`),
    weekday: (m) => DOW(m[1]),
    resolve: (m, now) => upcomingWeekday(now, DOW(m[1])),
  },
  {
    // 本周, 下周内, 这周末. Not 本周刊 or 下周期.
    kind: "day",
    re: re(`(${THIS}|下下?(?:个|個)?)${WEEK}(?:末|之?[内內])?(?![刊期年报報一二三四五六日天])`),
    resolve: (m, now) => endOfWeek(now, weeksAhead(m[1])),
  },
  { kind: "day", re: re("(?<![下上每])[周週]末"), resolve: (_m, now) => endOfWeek(now, 0) },
  {
    kind: "day",
    re: re(`(${THIS}|${NEXT})月(?:的)?(${NUM})[日号號]`),
    resolve: (m, now) => dayInMonth(now, m[1].startsWith("下") ? 1 : 0, hanNumber(m[2])),
  },
  {
    // "early / mid month" names no one day.
    kind: "day",
    re: re(`(${THIS}|${NEXT})月(?:份)?(?:月?([底末初中])|之?[内內])?(?![刊饼餅报報])`),
    resolve: (m, now) =>
      m[2] === "初" || m[2] === "中" ? null : endOfMonth(now, m[1].startsWith("下") ? 1 : 0),
  },
  {
    kind: "day",
    re: re("(?<![\\d一二三四五六七八九十个個下上本这這每])月(?:底|末)"),
    resolve: (_m, now) => endOfMonth(now, 0),
  },
  {
    kind: "day",
    re: re("(?<![去明后後前每\\d])年(?:底|末|[内內])(?=\\s*(?:之前|以前|前))"),
    phraseRe: re("年(?:底|末|[内內])"),
    resolve: (_m, now) => endOfYear(now),
  },
  {
    kind: "day",
    re: re(`(${NUM})月(?:份)?(?:底|末)`),
    resolve: (m, now) => endOfNamedMonth(now, hanNumber(m[1])),
  },
  {
    kind: "day",
    re: re(`(?:(\\d{4})\\s*年\\s*)?(${NUM})\\s*月\\s*(${NUM})\\s*(?:[日号號]|(?=\\s*${BEFORE}))`),
    phraseRe: re(`(?:(\\d{4})\\s*年\\s*)?(${NUM})\\s*月\\s*(${NUM})\\s*[日号號]?`),
    resolve: (m, now) => dayInNumberedMonth(now, m),
  },
  {
    // "15号前", "15日下午": the 15th. A bare "3号" may be a building or a line.
    kind: "day",
    re: re(
      `(?<![月\\d第])(${NUM})\\s*[日号號](?=\\s*(?:[（(][^()（）]{1,4}[)）])?\\s*(?:${BEFORE}|[当當]?[天日]?(?:${PART})|截止|截至|\\d{1,2}[:：点點时時]))`,
    ),
    phraseRe: re(`(?<![月\\d第])(${NUM})\\s*[日号號]`),
    resolve: (m, now) => upcomingDayOfMonth(now, hanNumber(m[1])),
  },
  {
    kind: "time",
    re: re(`(${PART})的?\\s*(${NUM})\\s*${HOUR_MARK}${MINUTES}`),
    resolve: (m) => clock(m[1], hanNumber(m[2]), minuteOf(m[3], m[4], m[5])),
  },
  {
    kind: "time",
    re: re(`(${PART})的?\\s*(\\d{1,2})\\s*[:：]\\s*(\\d{2})(?!\\d)`),
    resolve: (m) => clock(m[1], Number(m[2]), Number(m[3])),
  },
  {
    // 五点前: with no part of the day, one to six is the afternoon.
    kind: "time",
    re: re(`(?<![午第]\\s?)(${NUM})\\s*${HOUR_MARK}${MINUTES}(?=\\s*(?:${BEFORE}|截止|截至))`),
    phraseRe: re(`(?<![午第]\\s?)(${NUM})\\s*${HOUR_MARK}${MINUTES}`),
    resolve: (m) => {
      const hour = hanNumber(m[1]);
      return clock(isAfternoonHour(hour) ? "下午" : undefined, hour, minuteOf(m[2], m[3], m[4]));
    },
  },
  {
    // The same with a fullwidth or plain colon.
    kind: "time",
    re: re(
      `(?<![\\d:：])(\\d{1,2})\\s*[:：]\\s*(\\d{2})(?![\\d:：])(?=\\s*(?:${BEFORE}|截止|截至))`,
    ),
    phraseRe: re("(?<![\\d:：])(\\d{1,2})\\s*[:：]\\s*(\\d{2})(?![\\d:：])"),
    resolve: (m) => {
      const hour = Number(m[1]);
      return clock(isAfternoonHour(hour) ? "下午" : undefined, hour, Number(m[2]));
    },
  },
  {
    // A range of hours: "9-6点", "两到五点".
    kind: "time",
    re: re(`${NUM}[点點时時]?\\s*[-~～–—到至]\\s*${NUM}\\s*${HOUR_MARK}`),
    standalone: false,
    resolve: never,
  },
  {
    // An hour with no deadline word: it counts only beside a day ("明天三点").
    kind: "time",
    re: re(`(?<![午第几幾]\\s?)(${NUM})\\s*${HOUR_MARK}${MINUTES}`),
    standalone: false,
    resolve: (m) => clock(undefined, hanNumber(m[1]), minuteOf(m[2], m[3], m[4])),
  },
  {
    kind: "time",
    re: re(`${PART}|午夜|半夜|子夜|下班(?=\\s*${BEFORE})`),
    phraseRe: re(`${PART}|午夜|半夜|子夜|下班`),
    resolve: (m) => {
      if (m[0] === "凌晨") return null;
      return /早|晨|上午|[中正]午/.test(m[0]) ? END_OF_MORNING : END_OF_DAY;
    },
  },
  {
    // "within": 三天内, 24小时之内, 两周内.
    kind: "span",
    re: re(
      `(?<![\\d第])(\\d{1,3}|${HAN}{1,3})\\s*(?:个|個)?\\s*(小时|小時|钟头|鐘頭|天|日|${WEEK})\\s*(?:之|以)?[内內]`,
    ),
    resolve: (m, now) => spanMs(hanCount(m[1]), spanUnit(m[2]), now),
  },
];

function weeksAhead(word: string): number {
  if (!word.startsWith("下")) return 0;
  return word.startsWith("下下") ? 2 : 1;
}

const hanCount = (text: string) => (/^\d+$/.test(text) ? Number(text) : hanNumber(text));

function spanUnit(word: string): "hours" | "days" | "weeks" {
  if (/[时時头頭]/.test(word)) return "hours";
  return /[天日]/.test(word) ? "days" : "weeks";
}
