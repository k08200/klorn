/**
 * Whether the dates, times and amounts of an answer stand in what it was made from
 * (CHAT_FINDER_ENABLED). Code only. An answer of the cheapest model that says a figure
 * nobody wrote is given to the stronger one.
 *
 * It compares what is written, in all ways it may be written: "1월 15일", "Jan 15" and
 * 2027-01-15 are one day, "오후 3시" and 15:00 one time, 120만원 and 1,200,000 one
 * amount. A figure the answer worked out itself (a sum) counts as not found, and that
 * is right: then somebody stronger should have worked it out.
 */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAME = `(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?`;

const DATES: ReadonlyArray<{ re: RegExp; month: number; day: number; named?: boolean }> = [
  { re: /(?<!\d)\d{4}[-./年]\s?(\d{1,2})[-./月]\s?(\d{1,2})(?!\d)/g, month: 1, day: 2 },
  { re: /(?<!\d)(\d{1,2})\s*[월月]\s*(\d{1,2})\s*[일日号]/g, month: 1, day: 2 },
  {
    re: new RegExp(`\\b${MONTH_NAME}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)`, "gi"),
    month: 1,
    day: 2,
    named: true,
  },
  {
    re: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_NAME}\\b`, "gi"),
    month: 2,
    day: 1,
    named: true,
  },
  { re: /(?<![\d/.])(\d{1,2})\/(\d{1,2})(?![\d/])/g, month: 1, day: 2 },
];

const HALF = "(오전|오후|아침|저녁|밤|낮|上午|下午|晚上|早上|中午)";
const TIMES = [
  new RegExp(
    `${HALF}?\\s*(?<!\\d)(\\d{1,2})\\s*[시点點时時](?:\\s*(\\d{1,2})\\s*분?|\\s*(반|半))?`,
    "g",
  ),
  new RegExp(
    `${HALF}?\\s*(?<![\\d:])(\\d{1,2})[:：](\\d{2})(?!\\d)(?::\\d{2})?\\s*([ap]\\.?m)?`,
    "gi",
  ),
];
const CLOCK_12 = /(?<![\d:])(\d{1,2})\s*([ap])\.?m\b/gi;

const UNITS: Record<string, number> = {
  천: 1e3,
  만: 1e4,
  万: 1e4,
  백만: 1e6,
  천만: 1e7,
  억: 1e8,
  亿: 1e8,
  k: 1e3,
  m: 1e6,
};
const AMOUNT =
  /(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(백만|천만|천|만|억|万|亿|[km](?![a-z]))?/gi;

export interface Figures {
  /** "1-15", or "3-4|4-3" when the writer may have meant either. */
  dates: Set<string>;
  /** Minutes of a 12-hour clock: the half of the day is not compared. */
  times: Set<number>;
  amounts: Set<number>;
}

/** Everything of the text that is a day, a time or a number, and the text without them. */
export function figuresOf(text: string): Figures {
  let rest = text.normalize("NFKC");
  const figures: Figures = { dates: new Set(), times: new Set(), amounts: new Set() };
  for (const { re, month, day, named } of DATES) {
    rest = rest.replace(re, (whole, ...groups: string[]) => {
      const m = named
        ? MONTHS.indexOf(groups[month - 1].slice(0, 3).toLowerCase()) + 1
        : Number(groups[month - 1]);
      const d = Number(groups[day - 1]);
      if (m < 1 || m > 12 || d < 1 || d > 31) return whole;
      // 03/04 is March 4 to one writer and April 3 to another.
      const either = !named && whole.includes("/") && !/^\d{4}/.test(whole) && d <= 12 && d !== m;
      figures.dates.add(either ? `${m}-${d}|${d}-${m}` : `${m}-${d}`);
      return " ";
    });
  }
  const time = (hour: number, minute: number) => {
    if (hour <= 24 && minute < 60) figures.times.add((hour % 12) * 60 + minute);
  };
  rest = rest.replace(CLOCK_12, (_w, hour: string) => {
    time(Number(hour), 0);
    return " ";
  });
  for (const re of TIMES) {
    rest = rest.replace(re, (_w, _half, hour: string, minute?: string, half?: string) => {
      time(Number(hour), half && /반|半/.test(half) ? 30 : Number(minute ?? 0));
      return " ";
    });
  }
  for (const [, whole, fraction, unit] of rest.matchAll(AMOUNT)) {
    const number = Number(`${whole.replaceAll(",", "")}${fraction ?? ""}`);
    figures.amounts.add(Math.round(number * (unit ? UNITS[unit.toLowerCase()] : 1) * 100) / 100);
  }
  return figures;
}

/** Small numbers count things ("3 mails"); a year alone is no claim. */
const isClaim = (amount: number) => amount > 31 && !(amount >= 1990 && amount <= 2100);

/** The figures of `reply` that `basis` does not hold, as short text. Empty = all found. */
export function unfounded(reply: string, basis: string): string[] {
  const said = figuresOf(reply.replace(/\[S\d+\]/g, " "));
  const known = figuresOf(basis);
  const knownDays = new Set([...known.dates].flatMap((d) => d.split("|")));
  return [
    ...[...said.dates]
      .filter((d) => !d.split("|").some((x) => knownDays.has(x)))
      .map((d) => `date ${d}`),
    ...[...said.times]
      .filter((t) => !known.times.has(t))
      .map((t) => `time ${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`),
    ...[...said.amounts]
      .filter((a) => isClaim(a) && !known.amounts.has(a))
      .map((a) => `number ${a}`),
  ];
}
