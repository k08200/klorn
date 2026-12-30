/**
 * Calendar days as a mail writes them ("January 31, 2027", "2027.01.31",
 * "1월 31일", "2027年1月31日", "30 days"), for a coupon's last day. A day that
 * reads two ways (1/2/2027) is not read at all.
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
    /(?<![\d년年]\s?)(?<!\d)(\d{1,2})\s?[월月]\s?(\d{1,2})\s?[일日号]/gu,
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
const SPAN =
  /(?<![\d.,])(\d{1,3})\s?(?:(days?)|(weeks?)|(months?)|(일)(?:간|\s?이내|\s?동안|\s?내)|(天)(?:内|有效)?|(개월)|(个月))/giu;

/** The latest day `text` names, counting spans ("within 30 days") from `from`; null if none. */
export function lastDayIn(text: string, from: string): string | null {
  const days: string[] = [];
  for (const [pattern, read] of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const key = read(match, from);
      if (key) days.push(key);
    }
  }
  if (days.length > 0) return days.sort().at(-1) ?? null;
  const span = [...text.matchAll(SPAN)];
  if (span.length !== 1) return null;
  const [, count, , weeks, months, , , koMonths, zhMonths] = span[0];
  const unit = weeks ? 7 : months || koMonths || zhMonths ? 30 : 1;
  return addDaysToDateKey(from, Number(count) * unit);
}
