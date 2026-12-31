/**
 * Calendar days as a mail writes them ("January 31, 2027", "2027.01.31",
 * "1월 31일", "2027年1月31日", "30 days", "the end of March", "다음 주 금요일"), for a
 * coupon's last day. A day that reads two ways (1/2/2027, "next Friday") is not read
 * at all.
 */

import { addDaysToDateKey } from "../time-zone.js";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;

const pad = (n: number) => String(n).padStart(2, "0");

function dayKey(year: number, month: number, day: number): string | null {
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** The next such day on or after `from`, for a date written without its year. */
function nextDay(month: number, day: number, from: string): string | null {
  const year = Number(from.slice(0, 4));
  const key = dayKey(year, month, day);
  return key !== null && key >= from ? key : dayKey(year + 1, month, day);
}

type Read = (m: RegExpMatchArray, from: string) => string | null;
const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
const PATTERNS: [RegExp, Read][] = [
  [
    /(?<!\d)(20\d{2})\s?[-./년年]\s?(\d{1,2})\s?[-./월月]\s?(\d{1,2})(?!\d)/gu,
    (m) => dayKey(+m[1], +m[2], +m[3]),
  ],
  [
    new RegExp(String.raw`\b${MONTH}\s+${DAY}(?:,?\s+(20\d{2}))?(?!\d)`, "giu"),
    (m, from) => (m[3] ? dayKey(+m[3], month(m[1]), +m[2]) : nextDay(month(m[1]), +m[2], from)),
  ],
  [
    new RegExp(
      String.raw`(?<![\d,])\s?${DAY}\s+(?:of\s+)?${MONTH}(?:,?\s+(20\d{2}))?(?!\d)`,
      "giu",
    ),
    (m, from) => (m[3] ? dayKey(+m[3], month(m[2]), +m[1]) : nextDay(month(m[2]), +m[1], from)),
  ],
  [
    /(?<!\d\s?[년年]\s?)(?<!\d)(\d{1,2})\s?[월月]\s?(\d{1,2})\s?[일日号]/gu,
    (m, from) => nextDay(+m[1], +m[2], from),
  ],
  [
    /(?<!\d)(\d{1,2})\/(\d{1,2})\/(20\d{2})(?!\d)/gu,
    (m) => {
      const [a, b] = [+m[1], +m[2]];
      if (a > 12 && b <= 12) return dayKey(+m[3], b, a);
      return b > 12 || a === b ? dayKey(+m[3], a, b) : null;
    },
  ],
];
/** The last day of a month so many months after `from`'s own. */
function monthEnd(from: string, later: number): string {
  const [year, month] = from.split("-").map(Number);
  return new Date(Date.UTC(year, month + later, 0)).toISOString().slice(0, 10);
}
/** The end of a named month: this year's, or the next one's once it is over. */
function namedMonthEnd(month: number, from: string, year?: number): string | null {
  if (month < 1 || month > 12) return null;
  const end = (of: number) => new Date(Date.UTC(of, month, 0)).toISOString().slice(0, 10);
  if (year) return end(year);
  const own = end(Number(from.slice(0, 4)));
  return own >= from ? own : end(Number(from.slice(0, 4)) + 1);
}
/** A weekday (Monday 1 to Sunday 7) of the week `from` is in, or of the next; weeks start on Monday. */
function weekDay(from: string, day: number, weeksLater: number): string | null {
  const today = new Date(`${from}T00:00:00Z`).getUTCDay() || 7;
  const key = addDaysToDateKey(from, day - today + weeksLater * 7);
  return key >= from ? key : null;
}
const KO_DAYS = "월화수목금토일";
const ZH_DAYS = "一二三四五六日";
const zhDay = (text: string) => (text === "天" ? 7 : ZH_DAYS.indexOf(text) + 1);
/** Months, weeks and years as people say them in a letter. */
const SAID: [RegExp, Read][] = [
  [
    new RegExp(String.raw`\bend\s+of\s+${MONTH}(?:,?\s+(20\d{2}))?`, "giu"),
    (m, from) => namedMonthEnd(month(m[1]), from, m[2] ? +m[2] : undefined),
  ],
  [/\bend\s+of\s+(?:the|this)\s+month\b/giu, (_m, from) => monthEnd(from, 0)],
  [/\bend\s+of\s+next\s+month\b/giu, (_m, from) => monthEnd(from, 1)],
  [/\bend\s+of\s+(?:the|this)\s+year\b/giu, (_m, from) => `${from.slice(0, 4)}-12-31`],
  [
    /(?:(20\d{2})\s?년\s?)?(?<!\d)(\d{1,2})\s?월\s?(?:말(?!씀)|마지막\s?날|까지|안에)/gu,
    (m, from) => namedMonthEnd(+m[2], from, m[1] ? +m[1] : undefined),
  ],
  [/(?:이번\s?달|이달|당월)\s?(?:말(?!씀)|마지막\s?날|안에)/gu, (_m, from) => monthEnd(from, 0)],
  [/다음\s?달\s?(?:말|마지막\s?날)/gu, (_m, from) => monthEnd(from, 1)],
  [/(?:올해|금년)\s?말|연말까지/gu, (_m, from) => `${from.slice(0, 4)}-12-31`],
  [
    /(?:(20\d{2})\s?年\s?)?(?<![\d一二三四五六七八九十])(\d{1,2}|[一二三四五六七八九十]{1,2})\s?月(?:份)?[底末](?!薪)/gu,
    (m, from) => namedMonthEnd(countOf(m[2]), from, m[1] ? +m[1] : undefined),
  ],
  [
    /(?:本|当|这个?)月(?:的)?月?[底末]|(?<![\d一二三四五六七八九十个下上本当这])月底/gu,
    (_m, from) => monthEnd(from, 0),
  ],
  [/下个?月(?:月)?[底末]/gu, (_m, from) => monthEnd(from, 1)],
  [/(?:今年)?年底/gu, (_m, from) => `${from.slice(0, 4)}-12-31`],
  // "이번 달 31일", "本月31日".
  [
    /(?:이번\s?달|이달|本月|这个?月)\s?(\d{1,2})\s?[일日号]/gu,
    (m, from) => dayKey(+from.slice(0, 4), +from.slice(5, 7), +m[1]),
  ],
  [
    /(이번|다음)\s?주\s?([월화수목금토일])요일/gu,
    (m, from) => weekDay(from, KO_DAYS.indexOf(m[2]) + 1, m[1] === "다음" ? 1 : 0),
  ],
  [
    /(本|这个?|下个?)(?:周|星期|礼拜)([一二三四五六日天])/gu,
    (m, from) => weekDay(from, zhDay(m[2]), m[1].startsWith("下") ? 1 : 0),
  ],
];
const HAN_DAY = "[一二三四五六七八九十]{1,3}";
/** Other ways to write a day, where the words around it settle which part is the month. */
const WRITTEN: [RegExp, Read][] = [
  // "民国116年6月30日": the year counts from 1911.
  [
    /民国\s?(\d{2,3})\s?年\s?(\d{1,2})\s?月\s?(\d{1,2})/gu,
    (m) => dayKey(+m[1] + 1911, +m[2], +m[3]),
  ],
  [
    new RegExp(`(${HAN_DAY})月(${HAN_DAY})[日号]`, "gu"),
    (m, from) => nextDay(countOf(m[1]), countOf(m[2]), from),
  ],
  // "27. 03. 15까지".
  [
    /(?<![\d.]\s?)(\d{2})\.\s?(\d{1,2})\.\s?(\d{1,2})\.?(?=\s?까지)/gu,
    (m) => dayKey(2000 + +m[1], +m[2], +m[3]),
  ],
  // "~2/20(토)", "1/24为止": month first, as Korean and Chinese write it.
  [
    /(?<![\d/])(\d{1,2})\/(\d{1,2})(?!\/?\d)(?=\s?(?:[(（][월화수목금토일一二三四五六日][)）]|까지|为止|前))/gu,
    (m, from) => nextDay(+m[1], +m[2], from),
  ],
  // "03/31/27": only where one part cannot be a month.
  [
    /(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{2})(?![\d/])/gu,
    (m) => {
      const [a, b] = [+m[1], +m[2]];
      if (a > 12 === b > 12) return null;
      return a > 12 ? dayKey(2000 + +m[3], b, a) : dayKey(2000 + +m[3], a, b);
    },
  ],
];
const HAN_NUMBER: Record<string, number> = {
  一: 1,
  两: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};
const WORD_NUMBER: Record<string, number> = { one: 1, two: 2, three: 3, six: 6, twelve: 12 };
const SPAN =
  /(?<![\d.,第这])(\d{1,3}|[一两二三四五六七八九十]{1,3}|\b(?:one|two|three|six|twelve))\s?(?:(days?\b)|(weeks?\b|주(?:일|간)?\s?(?:안|이내|내|동안)|(?:周|星期|礼拜)(?:之?内|有效))|(months?\b)|(일)(?:간|\s?(?:이내|동안|내|안)|이\s?지나면|(?<=(?:부터|기간은?)\s?\d{1,3}\s?일)입니다)|(天)(?:内|有效)?|(개월)|(个月)|(years?\b|년\s?(?:이내|내|안)|年(?:之?内|有效)))/giu;

function countOf(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const word = WORD_NUMBER[text.toLowerCase()];
  if (word) return word;
  // 三十 = 30, 十五 = 15, 二十五 = 25.
  const [tens, ones] = text.includes("十") ? text.split("十") : ["", text];
  const ten = text.includes("十") ? (HAN_NUMBER[tens] ?? 1) * 10 : 0;
  return ten + (HAN_NUMBER[ones] ?? 0);
}

/** The same day so many months on; the last of the month when it is shorter. */
function monthsLater(from: string, months: number): string {
  const [year, month, day] = from.split("-").map(Number);
  const end = new Date(Date.UTC(year, month - 1 + months + 1, 0));
  return `${end.getUTCFullYear()}-${pad(end.getUTCMonth() + 1)}-${pad(Math.min(day, end.getUTCDate()))}`;
}

/** "Cleared on 1 February": the day after the last one. */
const GONE_THEN = /^[^\d\n]{0,10}(?:清零|作废|失效|소멸|사라)/u;

/** Every day `text` names, in order; spans aside. */
function daysIn(text: string, from: string): string[] {
  const days = new Set<string>();
  const gone = new Set<string>();
  for (const [pattern, read] of [...PATTERNS, ...WRITTEN, ...SAID]) {
    for (const match of text.matchAll(pattern)) {
      const key = read(match, from);
      if (!key) continue;
      days.add(key);
      if (GONE_THEN.test(text.slice(match.index + match[0].length))) gone.add(key);
    }
  }
  return [...days].filter((day) => !(gone.has(day) && days.has(addDaysToDateKey(day, -1)))).sort();
}

/** The one day `text` names in full; null when it names none or several. */
export function onlyDayIn(text: string, from: string): string | null {
  const days = daysIn(text, from);
  return days.length === 1 ? days[0] : null;
}

/** "Cat, 9 years": in English a span of years only where it says how long something holds. */
const HOLDS_FOR = /\b(?:within|next|valid|good\s+for|expir\w+)\b/iu;
/** "a year", "one year from today": people say one without a number. */
const A_YEAR = /\b(?:for|within)\s+a\s+year\b/iu;

/** The latest day `text` names, counting spans ("within 30 days") from `from`; null if none. Han text simplified. */
export function lastDayIn(text: string, from: string): string | null {
  const days = daysIn(text, from);
  if (days.length > 0) return days.at(-1) ?? null;
  const span = [...text.matchAll(SPAN)];
  if (span.length === 0 && A_YEAR.test(text)) return monthsLater(from, 12);
  if (span.length !== 1) return null;
  const [, count, , weeks, months, , , koMonths, zhMonths, years] = span[0];
  const many = countOf(count);
  if (many === 0) return null;
  if (years && /^y/i.test(years) && !HOLDS_FOR.test(text)) return null;
  if (years) return many <= 5 ? monthsLater(from, many * 12) : null;
  if (months || koMonths || zhMonths) return monthsLater(from, many);
  return addDaysToDateKey(from, many * (weeks ? 7 : 1));
}
