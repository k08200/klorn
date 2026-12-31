"use client";

/**
 * Month and Agenda views of Calendar v2 (calendar.md §4). Both list events per
 * day with the same colour bar and ⚠ rule as the time grid. In Month a day's
 * number opens that DAY (the old grid opened its first event — A2) and "+N
 * more" does the same.
 */

import Link from "next/link";
import { useT } from "../../lib/i18n";
import { deadlineHref, type MailDeadline, withDeadlines } from "./people-week";
import { eventsOnDay, type GridEventInput } from "./time-grid/layout";
import { noonOfKey } from "./zoned-time";

export interface ListEvent extends GridEventInput {
  title: string;
}

interface CommonProps<E extends ListEvent> {
  days: readonly string[];
  events: readonly E[];
  timeZone: string;
  todayKey: string;
  colorOf: (event: E) => string | null;
  describe: (event: E) => string;
  timeLabel: (event: E) => string;
  conflicts: ReadonlySet<string>;
  onOpen: (event: E) => void;
  onOpenDay: (dayKey: string) => void;
}

function Chip<E extends ListEvent>({
  event,
  color,
  label,
  time,
  overlaps,
  onOpen,
  tall,
}: {
  event: E;
  color: string | null;
  label: string;
  time: string;
  overlaps: boolean;
  onOpen: (event: E) => void;
  tall?: boolean;
}) {
  const { t } = useT();
  const bar = color ?? "var(--color-accent)";
  return (
    <button
      type="button"
      onClick={() => onOpen(event)}
      aria-label={label}
      className={`focus-ring flex w-full min-w-0 items-center gap-1.5 rounded-chip border-l-[3px] px-1.5 text-left text-ink hover:bg-hover ${
        tall ? "min-h-11 text-role-body" : "min-h-hit-sm text-role-caption"
      }`}
      style={{ borderLeftColor: bar }}
    >
      {time && <span className="shrink-0 tabular-nums text-ink-2">{time}</span>}
      {overlaps && (
        <span aria-hidden="true" className="shrink-0 text-state-warn-ink">
          ⚠
        </span>
      )}
      <span className="truncate">{event.title || t("common.untitled")}</span>
    </button>
  );
}

const MONTH_VISIBLE = 3;

export function MonthView<E extends ListEvent>({
  days,
  events,
  timeZone,
  todayKey,
  colorOf,
  describe,
  timeLabel,
  conflicts,
  onOpen,
  onOpenDay,
}: CommonProps<E>) {
  const { t, locale } = useT();
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  const dayLong = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  const month = days[15]?.slice(0, 7);
  return (
    <div
      data-cal-scroll
      className="min-h-0 flex-1 overflow-y-auto rounded-card border border-hairline bg-surface-panel"
    >
      <div className="grid grid-cols-7 border-b border-hairline">
        {days.slice(0, 7).map((d) => (
          <div key={d} className="px-2 py-1.5 text-center text-role-caption text-ink-3">
            {weekday.format(noonOfKey(d))}
          </div>
        ))}
      </div>
      <ul className="grid grid-cols-7">
        {days.map((day) => {
          const list = eventsOnDay(events, day, timeZone);
          const visible = list.slice(0, MONTH_VISIBLE);
          const hidden = list.length - visible.length;
          const inMonth = day.slice(0, 7) === month;
          const isToday = day === todayKey;
          return (
            <li
              key={day}
              className={`min-h-28 border-r border-b border-hairline px-1 py-1 ${
                inMonth ? "" : "bg-surface-canvas"
              }`}
            >
              <button
                type="button"
                onClick={() => onOpenDay(day)}
                aria-label={t("calendar.v2.openDay", {
                  day: dayLong.format(noonOfKey(day)),
                  count: String(list.length),
                })}
                aria-current={isToday ? "date" : undefined}
                className={`focus-ring mb-0.5 inline-flex min-h-hit-sm min-w-hit-sm items-center justify-center rounded-full px-1 text-role-caption tabular-nums ${
                  isToday
                    ? "bg-accent-solid text-accent-solid-ink"
                    : inMonth
                      ? "text-ink hover:bg-hover"
                      : "text-ink-3 hover:bg-hover"
                }`}
              >
                {Number(day.slice(8, 10))}
              </button>
              <div className="flex flex-col gap-0.5">
                {visible.map((event) => (
                  <Chip
                    key={event.id}
                    event={event}
                    color={colorOf(event)}
                    label={describe(event)}
                    time={event.allDay ? "" : timeLabel(event).split("–")[0]}
                    overlaps={conflicts.has(event.id)}
                    onOpen={onOpen}
                  />
                ))}
                {hidden > 0 && (
                  <button
                    type="button"
                    onClick={() => onOpenDay(day)}
                    className="focus-ring min-h-hit-sm rounded-chip px-1.5 text-left text-role-caption text-ink-2 hover:bg-hover"
                  >
                    {t("calendar.more", { count: String(hidden) })}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A mail's deadline, or a time it offers, among the day's events; it opens the mail. */
function DueRow({ item, label }: { item: MailDeadline; label: string }) {
  const props = {
    title: item.title,
    "data-testid": item.offer ? "calendar-offer" : "calendar-deadline",
    "data-urgent": item.urgent || undefined,
    className: "ph-cal-due-day ph-cal-agenda-due focus-ring",
  };
  const words = <span>{label}</span>;
  if (!item.emailId) return <div {...props}>{words}</div>;
  return (
    <Link {...props} href={deadlineHref(item.emailId)}>
      {words}
    </Link>
  );
}

export function AgendaView<E extends ListEvent>({
  days,
  events,
  timeZone,
  todayKey,
  colorOf,
  describe,
  timeLabel,
  conflicts,
  onOpen,
  onOpenDay,
  due,
}: CommonProps<E> & {
  /** PEOPLE_HOME: the deadlines read from mail, each at its time. */
  due?: { deadlines: readonly MailDeadline[]; deadlineLabel: (item: MailDeadline) => string };
}) {
  const { t, locale } = useT();
  const dayLong = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  const withEvents = days.map((day) => ({
    day,
    list: withDeadlines(
      eventsOnDay(events, day, timeZone),
      due?.deadlines.filter((item) => item.dayKey === day) ?? [],
    ),
  }));
  const empty = withEvents.every((d) => d.list.length === 0);
  return (
    <div
      data-cal-scroll
      className="min-h-0 flex-1 overflow-y-auto rounded-card border border-hairline bg-surface-panel p-2"
    >
      {empty ? (
        <p className="px-2 py-6 text-center text-role-body text-ink-2">
          {t("calendar.v2.agendaEmpty")}
        </p>
      ) : (
        withEvents
          .filter((d) => d.list.length > 0)
          .map(({ day, list }) => (
            <section key={day} aria-label={dayLong.format(noonOfKey(day))} className="mb-3">
              <h3 className="px-1 py-1">
                <button
                  type="button"
                  onClick={() => onOpenDay(day)}
                  aria-current={day === todayKey ? "date" : undefined}
                  className="focus-ring min-h-hit-sm rounded-control px-1 text-role-label text-ink-2 hover:bg-hover"
                >
                  {dayLong.format(noonOfKey(day))}
                  {day === todayKey ? ` · ${t("calendar.v2.today")}` : ""}
                </button>
              </h3>
              <ul className="flex flex-col gap-1">
                {list.map((entry) => {
                  if ("deadline" in entry) {
                    const { deadline } = entry;
                    return (
                      <li key={`due:${deadline.key}`}>
                        <DueRow item={deadline} label={due?.deadlineLabel(deadline) ?? ""} />
                      </li>
                    );
                  }
                  const { event } = entry;
                  return (
                    <li key={event.id}>
                      <Chip
                        event={event}
                        color={colorOf(event)}
                        label={describe(event)}
                        time={event.allDay ? t("calendar.v2.allDay") : timeLabel(event)}
                        overlaps={conflicts.has(event.id)}
                        onOpen={onOpen}
                        tall
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
      )}
    </div>
  );
}
