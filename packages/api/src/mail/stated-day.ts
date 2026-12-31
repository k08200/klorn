/**
 * A calendar day the model names for a coupon's last day, checked against the mail's
 * own words. No list of ways to say a day can be complete ("bis 28.2.", "EXP=20270630",
 * "until the month of your birthday is over"), so the model works it out and this only
 * asks whether the words it points at allow that day: its numbers, its month, its
 * weekday or the length of time stand there. Words that read as two days allow none.
 */

import { addDaysToDateKey } from "../time-zone.js";
import { countOf, daysIn, lastDayIn } from "./day-text.js";
import { simplified } from "./han-text.js";

const DAY_MS = 86_400_000;
/** A coupon hardly runs longer; a year misread does. */
const MAX_YEARS = 5;
/** "The 24th", "Sunday": without a month it is the next one. */
const NEAR_DAYS = 31;
const WEEK_DAYS = 14;
/** "Until the month is over". */
const MONTH_END_DAYS = 62;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAME =
  /(?<![a-z])(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])/giu;
/** Sunday first, as Date counts them. */
const WEEKDAYS: RegExp[] = [
  /(?<![a-z])sun(?:day)?(?![a-z])|일요일|[(（]\s?[일日]\s?[)）]|(?:周|星期|礼拜)[日天]/iu,
  /(?<![a-z])mon(?:day)?(?![a-z])|월요일|[(（]\s?[월一]\s?[)）]|(?:周|星期|礼拜)一/iu,
  /(?<![a-z])tue(?:s(?:day)?)?(?![a-z])|화요일|[(（]\s?[화二]\s?[)）]|(?:周|星期|礼拜)二/iu,
  /(?<![a-z])wed(?:nesday)?(?![a-z])|수요일|[(（]\s?[수三]\s?[)）]|(?:周|星期|礼拜)三/iu,
  /(?<![a-z])thu(?:rs(?:day)?)?(?![a-z])|목요일|[(（]\s?[목四]\s?[)）]|(?:周|星期|礼拜)四/iu,
  /(?<![a-z])fri(?:day)?(?![a-z])|금요일|[(（]\s?[금五]\s?[)）]|(?:周|星期|礼拜)五/iu,
  /(?<![a-z])sat(?:urday)?(?![a-z])|토요일|[(（]\s?[토六]\s?[)）]|(?:周|星期|礼拜)六/iu,
];
/** "最后一天" is the last day, not one day. */
const HAN_NUMBER = /(?<![后第这])[一二三四五六七八九十]{1,3}(?=\s?[月日号天周年个])/gu;
const WORD_NUMBER: Record<string, number> = {
  a: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
};
/** An hour of the day is no part of a date. */
const CLOCK =
  /\d{1,2}[:：]\d{2}(?:[:：]\d{2})?|\d{1,2}\s?(?:시|点|點|時)(?:\s?\d{1,2}\s?분)?|\b\d{1,2}\s?[ap]\.?m\b\.?/giu;
/** "1/3/27", "1.3.2027", "1/3": two small numbers that may be a day and a month either way. */
const TWO_WAYS =
  /(?<![\d./-])(\d{1,2})\s?([/.-])\s?(\d{1,2})(?!\d)(?:\s?\2\s?(?:20)?\d{2}(?!\d))?/gu;
/** Korean and Chinese write the month first. */
const EAST_ASIAN = /[\p{Script=Han}\p{Script=Hangul}]/u;

const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS;

function isDay(value: string): boolean {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

/** Whether `words` can mean `day`. Han text simplified. */
export function wordsAllowDay(words: string, day: string, from: string): boolean {
  if (!isDay(day)) return false;
  const [year, month, date] = day.split("-").map(Number);
  const ahead = daysBetween(from, day);
  if (ahead > MAX_YEARS * 366) return false;
  const text = words.replace(CLOCK, " ");
  const compact = day.replaceAll("-", "");
  if (new RegExp(`(?<!\\d)(?:20)?${compact.slice(2)}(?!\\d)`).test(text)) return true;

  const numbers = [
    ...[...text.matchAll(/\d+/g)].map(([digits]) => Number(digits)),
    ...[...text.matchAll(HAN_NUMBER)].map(([han]) => countOf(han)),
  ];
  const names = [...text.matchAll(MONTH_NAME)].map(
    ([, name]) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1,
  );
  const weekdays = WEEKDAYS.flatMap((pattern, i) => (pattern.test(text) ? [i] : []));
  const onWeekday = weekdays.includes(new Date(`${day}T00:00:00Z`).getUTCDay());
  // A year that is written must be this one; 民国 116 is 2027.
  const years = numbers.filter((n) => n >= 2000 && n < 2100);
  if (years.length > 0 && !years.includes(year)) return false;
  // "28 February (Sunday)" names a day that is one.
  if (weekdays.length === 1 && !onWeekday) return false;

  for (const [, a, , b] of text.matchAll(TWO_WAYS)) {
    const [first, second] = [Number(a), Number(b)];
    if (first === second || first > 12 || second > 12) continue;
    if (EAST_ASIAN.test(text)) {
      if (first === date && second === month) return false;
    } else if (names.length === 0 && !onWeekday) return false;
  }

  const monthSaid = names.includes(month) || numbers.includes(month);
  if (numbers.includes(date)) {
    if (monthSaid && (date !== month || names.includes(month) || count(numbers, date) > 1)) {
      return true;
    }
    if (names.length === 0 && ahead >= 0 && ahead <= NEAR_DAYS && !LENGTH.test(text)) return true;
  }
  // "Within three weeks", "6개월 안에".
  const lengths = [
    ...numbers,
    ...Object.entries(WORD_NUMBER).flatMap(([word, n]) =>
      new RegExp(`\\b${word}\\b`, "i").test(text) ? [n] : [],
    ),
  ];
  if (LENGTH.test(text) && lengths.some((n) => isAfter(from, day, n))) return true;
  if (onWeekday && ahead >= 0 && ahead <= WEEK_DAYS) return true;
  const noOther = numbers.every((n) => n === month || n === year);
  // "The last Sunday of March".
  if (onWeekday && monthSaid && noOther) return true;
  // "The end of March", "3월까지", and "until your birthday month is over".
  const monthEnd = addDaysToDateKey(day, 1).endsWith("-01");
  if (!monthEnd) return false;
  if (names.length > 0 || numbers.length > 0) {
    return monthSaid && noOther;
  }
  return !/\d/.test(words) && weekdays.length === 0 && ahead >= 0 && ahead <= MONTH_END_DAYS;
}

const LENGTH =
  /\b(?:days?|weeks?|months?|years?|fortnight)\b|\d\s?(?:일\s?(?:간|이내|동안|안|내)|주|개월|년)|[\d一二两三四五六七八九十]\s?(?:天|个?(?:周|星期|月)|日内|年内)/iu;
const count = (numbers: readonly number[], n: number) => numbers.filter((one) => one === n).length;

/** `day` lies `n` days, weeks, months or years after `from`, counted either way. */
function isAfter(from: string, day: string, n: number): boolean {
  if (n < 1 || n > 400) return false;
  const ahead = daysBetween(from, day);
  if ([n, n * 7].some((length) => Math.abs(ahead - length) <= 1)) return true;
  const [y, m, d] = from.split("-").map(Number);
  return [n, n * 12].some((months) => {
    const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
    const same = new Date(Date.UTC(y, m - 1 + months, Math.min(d, last)));
    return Math.abs(daysBetween(day, same.toISOString().slice(0, 10))) <= 1;
  });
}

const BEFORE_CHARS = 200;
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * The last day by what the model says of it: the words it points at and the day it
 * works out from them. Where the rules read those words too, both must agree; a length
 * of time ("30 days") the rules count better. Null: the mail does not bear it out.
 */
export function statedDay(
  said: { until: unknown; day: unknown },
  mailText: string,
  from: string,
): string | null {
  const { until, day } = said;
  if (typeof until !== "string" || until.trim() === "" || until.length > 200) return null;
  const words = simplified(until);
  const text = simplified(mailText);
  // Copied, spacing and marks aside; else a line of the mail must say it.
  const stands = letters(text).includes(letters(words)) && letters(words) !== "";
  const named = typeof day === "string" && isDay(day) ? day : null;
  if (!stands) {
    const lines = text.split("\n");
    const own = named ?? lastDayIn(words, from);
    return own !== null && lines.some((line) => lastDayIn(line, from) === own) ? own : null;
  }
  const read = lastDayIn(words, from);
  if (read !== null) {
    if (named === null || named === read) return read;
    // Two days read in the same words: neither.
    if (daysIn(words, from).length > 0) return null;
    // A length of time the rules count better, unless the words name a day besides.
    const near = Math.abs(daysBetween(read, named)) <= 1;
    return !near && wordsAllowDay(words, named, from) ? named : read;
  }
  if (named === null) return null;
  if (wordsAllowDay(words, named, from)) return named;
  // "It is good until that day": the day stands in the words before.
  if (/\d/.test(words)) return null;
  const at = text.toLowerCase().indexOf(words.trim().toLowerCase());
  const before = at < 0 ? "" : text.slice(Math.max(0, at - BEFORE_CHARS), at);
  return daysIn(before, from).includes(named) ? named : null;
}
