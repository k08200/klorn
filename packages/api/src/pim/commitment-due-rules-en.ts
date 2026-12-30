/** English deadline wording. */

import {
  dayOfWeek,
  endOfMonth,
  endOfWeek,
  endOfYear,
  type LocalNow,
  plusDays,
  upcomingDayOfMonth,
  upcomingWeekday,
  validDateKey,
} from "./commitment-due-calendar.js";
import {
  type DueRule,
  END_OF_DAY,
  END_OF_MORNING,
  hhmm,
  int,
  monthDay,
  never,
  spanMs,
  textBefore,
} from "./commitment-due-rule-kit.js";

const WEEKDAY = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";
const DOW: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAME =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const COUNT_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3 };

/** 12h → 24h. "12am" could be either end of a day: null. */
function hour24(hour: number, meridiem: string): number | null {
  if (hour < 1 || hour > 12) return null;
  if (meridiem.toLowerCase() === "a") return hour === 12 ? null : hour;
  return hour === 12 ? 12 : hour + 12;
}

function monthIndex(name: string): number {
  return MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
}

/** "may" is also a modal verb ("may 5 people join"): only a capitalized May is a month. */
function isMonthToken(token: string | undefined): boolean {
  return token !== undefined && (token.toLowerCase() !== "may" || /^M/.test(token));
}

/** "this <weekday>" must still be ahead; "next <weekday>" only when both readings agree. */
function weekday(now: LocalNow, modifier: string | undefined, dow: number): string | null {
  const mod = modifier?.toLowerCase();
  if (mod === "this") {
    const day = dayOfWeek(now, dow, 0);
    return day >= now.dateKey ? day : null;
  }
  if (mod === "next") {
    const coming = upcomingWeekday(now, dow) ?? plusDays(now, 7);
    return coming === dayOfWeek(now, dow, 1) ? coming : null;
  }
  return upcomingWeekday(now, dow);
}

const HOUR_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const MINUTE_WORDS: Record<string, number> = { fifteen: 15, thirty: 30, "forty-five": 45 };
/** What may follow an hour said without "o'clock"; "by five people" and "by 5%" are amounts. */
const AFTER_HOUR = `(?=\\s*(?:$|[;!?)]|[.,](?!\\s?\\d)|(?:today|tonight|tomorrow|please|pls|thanks|thank\\s+you|if|so|at\\s+the\\s+latest|sharp|(?:on|this|next)\\s+(?:${WEEKDAY}|the|${MONTH_NAME})|${WEEKDAY}|[ecmp][sd]?t)\\b))`;
const SPOKEN_HOUR = `(?:(half|quarter)\\s+(past|to)\\s+)?(?:(one|two|three|four|five|six)(?:[\\s-](fifteen|thirty|forty-five))?|([1-6]))(?:\\s*o['’]?\\s?clock\\b|${AFTER_HOUR})`;
const CHANGE_VERB =
  /\b(?:(?:increas|decreas|reduc|lower|rais|multipl|divid|exceed|extend|adjust|mov|chang|widen|shorten|shrink|expand|trimm?|bump|push)(?:e[sd]?|ed|ing|s|y|ie[sd])?|cut(?:s|ting)?|drop(?:s|ped|ping)?|differ(?:s|ed)?|gr[eo]wn?|fall(?:s|en)?|fell|rises?|risen|rose|short|off)\b/gi;
const ASK_VERB =
  /\b(?:reply|respond|confirm|answer|send|get\s+back|let\s+(?:me|us)\s+know|quote|call|need|have|done|finish|deliver|submit|pay|sign)\b/gi;

/** "reduce it by five", "a two by four", "one by one": an amount or a size, not an hour. */
function isAmount(before: string): boolean {
  if (/(?:\d|\b(?:one|two|three|four|five|six|eight|ten))["”']?\s+by\s+$/i.test(before))
    return true;
  if (!/\bby\s+$/i.test(before)) return false;
  const lastAt = (re: RegExp) => [...before.matchAll(re)].pop()?.index ?? -1;
  return lastAt(CHANGE_VERB) > lastAt(ASK_VERB);
}

/** "five", "four thirty", "half past two", "quarter to three", in the afternoon. */
function spokenClock(m: RegExpMatchArray): string | null {
  const hour = 12 + (m[3] ? HOUR_WORDS[m[3].toLowerCase()] : int(m[5]));
  const added = m[4] ? MINUTE_WORDS[m[4].toLowerCase()] : 0;
  if (!m[1]) return hhmm(hour, added);
  const part = m[1].toLowerCase() === "half" ? 30 : 15;
  if (added > 0) return null;
  if (m[2].toLowerCase() === "past") return hhmm(hour, part);
  return part === 15 ? hhmm(hour - 1, 45) : null;
}

export const EN_RULES: DueRule[] = [
  {
    // Past and recurring days are never a deadline: "last Friday", "every Monday".
    kind: "day",
    re: new RegExp(
      `\\b(?:yesterday|(?:last|past|previous)\\s+(?:week|month|night|${WEEKDAY})|every\\s+(?:day|week|month|${WEEKDAY})|(?:\\d{1,3}|an?|one|two|three)\\s+(?:hours?|days?|weeks?|months?)\\s+ago)\\b`,
      "gi",
    ),
    standalone: false,
    resolve: never,
  },
  { kind: "day", re: /\b(?:today|tonight)\b/gi, resolve: (_m, now) => plusDays(now, 0) },
  { kind: "day", re: /\b(?:tomorrow|tmrw)\b/gi, resolve: (_m, now) => plusDays(now, 1) },
  {
    kind: "day",
    re: /\b(?:the\s+)?day\s+after\s+tomorrow\b/gi,
    resolve: (_m, now) => plusDays(now, 2),
  },
  {
    kind: "day",
    re: new RegExp(`\\b(?:(this|next|coming)\\s+)?(${WEEKDAY})\\b`, "gi"),
    weekday: (m) => (m[1] ? undefined : DOW[m[2].toLowerCase()]),
    resolve: (m, now) => weekday(now, m[1], DOW[m[2].toLowerCase()]),
  },
  {
    kind: "day",
    re: /\b(?:(?:the\s+)?end\s+of\s+(?:the\s+|this\s+)?week|eow|this\s+week|(?:this\s+)?weekend)\b/gi,
    resolve: (_m, now) => endOfWeek(now, 0),
  },
  {
    kind: "day",
    re: /\b(?:(?:the\s+)?end\s+of\s+next\s+week|next\s+week(?:end)?)\b/gi,
    resolve: (_m, now) => endOfWeek(now, 1),
  },
  {
    kind: "day",
    re: /\b(?:(?:the\s+)?end\s+of\s+(?:the\s+|this\s+)?month|eom|this\s+month)\b/gi,
    resolve: (_m, now) => endOfMonth(now, 0),
  },
  {
    kind: "day",
    re: /(?<=\b(?:by|before)\s+)(?:(?:the\s+)?end\s+of\s+(?:the\s+|this\s+)?year|eoy)\b/gi,
    phraseRe: /\b(?:(?:the\s+)?end\s+of\s+(?:the\s+|this\s+)?year|eoy)\b/gi,
    resolve: (_m, now) => endOfYear(now),
  },
  {
    kind: "day",
    re: /\b(?:(?:the\s+)?end\s+of\s+next\s+month|next\s+month)\b/gi,
    resolve: (_m, now) => endOfMonth(now, 1),
  },
  {
    kind: "day",
    re: new RegExp(
      `\\b(${MONTH_NAME})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?`,
      "gi",
    ),
    accept: (m) => isMonthToken(m[1]),
    resolve: (m, now) => monthDay(now, monthIndex(m[1]), int(m[2]), m[3]),
  },
  {
    kind: "day",
    re: new RegExp(
      `\\b(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_NAME})\\b(?:,?\\s+(\\d{4})\\b)?`,
      "gi",
    ),
    accept: (m) => isMonthToken(m[2]),
    resolve: (m, now) => monthDay(now, monthIndex(m[2]), int(m[1]), m[3]),
  },
  {
    kind: "day",
    re: /\bthe\s+(\d{1,2})(?:st|nd|rd|th)\b/gi,
    resolve: (m, now) => upcomingDayOfMonth(now, int(m[1])),
  },
  {
    kind: "day",
    re: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    resolve: (m) => validDateKey(int(m[1]), int(m[2]), int(m[3])),
  },
  {
    kind: "time",
    re: /\b(\d{1,2})(?::(\d{2}))?\s*([ap])(?:\.m\.?|m)(?![a-z])/gi,
    resolve: (m) => hhmm(hour24(int(m[1]), m[3]), m[2] ? int(m[2]) : 0),
  },
  {
    // "by five", "before 4", "by three o'clock": with no am/pm, one to six is
    // the afternoon. Only right after a deadline word; elsewhere it stays unread.
    kind: "time",
    re: new RegExp(
      `(?<=\\b(?:(?:by|before|no\\s+later\\s+than)|(?:today|tonight|tomorrow|${WEEKDAY}),?\\s+at)\\s+)${SPOKEN_HOUR}`,
      "gi",
    ),
    phraseRe: new RegExp(`(?<=^\\s*|\\b(?:by|before|than|at)\\s+)${SPOKEN_HOUR}`, "gi"),
    accept: (m) => /clock$/i.test(m[0]) || m[1] !== undefined || !isAmount(textBefore(m)),
    resolve: spokenClock,
  },
  {
    kind: "time",
    re: /(?!)/g,
    phraseRe: /(?<![\d:])([1-6]):([0-5]\d)\b(?!\s*[ap]\.?m)/gi,
    resolve: (m) => hhmm(int(m[1]) + 12, int(m[2])),
  },
  {
    // 24h only from 13:00; "8:00" is AM or PM.
    kind: "time",
    re: /\b(\d{1,2}):(\d{2})\b(?!\s*[ap]\.?m)/gi,
    resolve: (m) => {
      const hour = int(m[1]);
      return hhmm(hour >= 13 && hour <= 23 ? hour : null, int(m[2]));
    },
  },
  { kind: "time", re: /\b(?:noon|midday)\b/gi, resolve: () => END_OF_MORNING },
  {
    // Midnight closes the day it is named with. Not a color ("midnight blue").
    kind: "time",
    re: new RegExp(
      `(?<=\\b(?:by|before|until|till|than|at|today|tomorrow|${WEEKDAY}),?\\s+)midnight\\b(?!\\s+(?:blue|black|navy|oil|snack|green|purple))|\\bmidnight(?=,?\\s+(?:today|tonight|tomorrow|(?:on|this|next)\\s+(?:${WEEKDAY})|${WEEKDAY})\\b)`,
      "gi",
    ),
    phraseRe: /\bmidnight\b/gi,
    resolve: () => END_OF_DAY,
  },
  {
    kind: "time",
    re: /\b(?:eod|cob|eob|end\s+of\s+(?:the\s+)?(?:business\s+)?day|close\s+of\s+business)\b/gi,
    resolve: () => END_OF_DAY,
  },
  {
    kind: "time",
    re: /\b(?:this\s+)?(morning|afternoon|evening|night)\b/gi,
    resolve: (m) => (m[1].toLowerCase() === "morning" ? END_OF_MORNING : END_OF_DAY),
  },
  {
    kind: "span",
    re: /\b(?:within|in)\s+(?:the\s+next\s+)?(\d{1,3}|an?|one|two|three)\s+(hours?|hrs?|days?|weeks?)\b(?!\s+or\b)/gi,
    resolve: (m, now) => spanMs(COUNT_WORDS[m[1].toLowerCase()] ?? int(m[1]), m[2], now),
  },
];
