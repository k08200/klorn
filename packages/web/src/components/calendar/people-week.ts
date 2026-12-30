/**
 * The calendar's inside under PEOPLE_HOME (founder design v10, picture 5): its
 * title, its hour labels, and the mail deadlines drawn between the events.
 * Pure, so the api package's vitest pins it.
 */

import { dayKeyIn, minutesIn, noonOfKey } from "./zoned-time";

/** "December 23 – 29"; in Korean "12월 23일부터 29일". The year only when it is not this one. */
export function spanTitle(days: readonly string[], todayKey: string, locale: string): string {
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return "";
  const year = todayKey.slice(0, 4);
  const thisYear = first.startsWith(year) || last.startsWith(year);
  const format = new Intl.DateTimeFormat(locale, {
    month: "long",
    day: "numeric",
    ...(days.length === 1 && { weekday: "long" }),
    ...(!thisYear && { year: "numeric" }),
    timeZone: "UTC",
  });
  if (days.length === 1) return format.format(noonOfKey(first));
  const ko = locale.startsWith("ko");
  // Over New Year a range would name both years; the days alone are clear.
  if (thisYear && first.slice(0, 4) !== last.slice(0, 4)) {
    return [first, last].map((day) => format.format(noonOfKey(day))).join(ko ? "부터 " : " – ");
  }
  const text = format.formatRange(noonOfKey(first), noonOfKey(last));
  return ko ? text.replace(/\s*[~–-]\s*/, "부터 ") : text;
}

/** "오전 9", "9 AM", "上午9": the hour beside its line. Korean says noon. */
export function hourLabel(hour: number, locale: string): string {
  if (hour === 12 && locale.startsWith("ko")) return "낮 12";
  return new Intl.DateTimeFormat(locale, { hour: "numeric", hour12: true, timeZone: "UTC" })
    .formatToParts(new Date(Date.UTC(2026, 0, 1, hour)))
    .map((part) =>
      part.type === "literal" && part.value.trim() !== ""
        ? ""
        : part.value.replace(/[\u202f\u00a0]/g, " "),
    )
    .join("")
    .trim();
}

/** "오후 6시", "6 PM", "6:30 PM": as the strip says a deadline's time. */
export function dueTime(at: Date, minutes: number, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "numeric",
    hour12: true,
    ...(minutes % 60 !== 0 && { minute: "2-digit" }),
  }).format(at);
}

/** A deadline read from a mail, as far as the calendar needs it. */
export interface DeadlineInput {
  emailId: string | null;
  title: string;
  /** Who waits for the answer; null when the deadline is not about a person. */
  name: string | null;
  dueAt: string | null;
  dueTimeKnown?: boolean;
}

export interface MailDeadline {
  key: string;
  emailId: string | null;
  title: string;
  name: string | null;
  at: Date;
  dayKey: string;
  /** Minutes from midnight; null when only the day is known. */
  minutes: number | null;
  /** Today's, or already past: the only ones in red. */
  urgent: boolean;
  /** Not a deadline: a time the mail offers for a meeting, drawn as an outline. */
  offer?: true;
}

/** The mail says when it would start, not for how long: an hour is drawn. */
export const OFFER_MINUTES = 60;

/** The times the waiting mails offer, one entry each, between the deadlines. */
export function mailOffers(
  items: readonly {
    emailId: string;
    title: string;
    name: string;
    offeredTimes?: readonly string[];
  }[],
  timeZone: string,
): MailDeadline[] {
  return items.flatMap((item) =>
    (item.offeredTimes ?? []).flatMap((value) => {
      const at = new Date(value);
      if (Number.isNaN(at.getTime())) return [];
      return [
        {
          key: `offer:${item.emailId}:${value}`,
          emailId: item.emailId,
          title: item.title,
          name: item.name,
          at,
          dayKey: dayKeyIn(at, timeZone),
          minutes: minutesIn(at, timeZone),
          urgent: false,
          offer: true as const,
        },
      ];
    }),
  );
}

/** The mail behind a deadline, opened without marking it read. */
export const deadlineHref = (emailId: string) =>
  `/email/${encodeURIComponent(emailId)}?markRead=false&queue=all`;

/**
 * One day's events with its deadlines between them: a deadline without a time
 * comes first with the all-day events, the others at their time.
 */
export function withDeadlines<E extends { allDay: boolean; startTime: string }>(
  events: readonly E[],
  deadlines: readonly MailDeadline[],
): ({ event: E } | { deadline: MailDeadline })[] {
  const entries = [
    ...deadlines.map((deadline) => ({
      at: deadline.minutes === null ? Number.NEGATIVE_INFINITY : deadline.at.getTime(),
      entry: { deadline },
    })),
    ...events.map((event) => ({
      at: event.allDay ? Number.NEGATIVE_INFINITY : new Date(event.startTime).getTime(),
      entry: { event },
    })),
  ];
  // Equal keys keep their order: -Infinity minus itself would not be a number.
  return entries
    .sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? -1 : 1))
    .map(({ entry }) => entry);
}

/** A deadline given as a day only is stored as its last minute. */
const END_OF_DAY = 23 * 60 + 59;

export function mailDeadlines(
  items: readonly DeadlineInput[],
  todayKey: string,
  timeZone: string,
): MailDeadline[] {
  return items.flatMap((item, index) => {
    const at = item.dueAt ? new Date(item.dueAt) : null;
    if (!at || Number.isNaN(at.getTime())) return [];
    const dayKey = dayKeyIn(at, timeZone);
    const minutes = minutesIn(at, timeZone);
    return [
      {
        key: `${item.emailId ?? "loose"}:${index}`,
        emailId: item.emailId,
        title: item.title,
        name: item.name,
        at,
        dayKey,
        minutes: item.dueTimeKnown === false || minutes === END_OF_DAY ? null : minutes,
        urgent: dayKey <= todayKey,
      },
    ];
  });
}
