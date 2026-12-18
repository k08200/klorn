"use client";

/**
 * Year view of Calendar v2 (calendar plan 2026-12-18, R12): twelve mini months
 * with a dot under every day that has events. A day opens the Day view, a
 * month's name opens the Month view. One tab stop for the whole year (roving
 * tabindex): arrows move a day / a week, Home/End the week, PageUp/PageDown a
 * month, Enter or Space opens the day.
 */

import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import { busyDayCounts, type DayKeyEvent } from "./day-keys";
import { yearMonths } from "./view-model";
import { addDays, noonOfKey } from "./zoned-time";

export function YearView({
  anchor,
  events,
  timeZone,
  todayKey,
  onOpenDay,
  onOpenMonth,
}: {
  anchor: string;
  events: readonly DayKeyEvent[];
  timeZone: string;
  todayKey: string;
  onOpenDay: (dayKey: string) => void;
  onOpenMonth: (monthKey: string) => void;
}) {
  const { t, locale } = useT();
  const months = useMemo(() => yearMonths(anchor), [anchor]);
  const counts = useMemo(() => busyDayCounts(events, timeZone), [events, timeZone]);
  const year = anchor.slice(0, 4);

  // The one focusable day: the anchor, or today when it is in this year.
  const initialFocus = todayKey.slice(0, 4) === year ? todayKey : anchor;
  const [focusKey, setFocusKey] = useState(initialFocus);
  useEffect(() => setFocusKey(initialFocus), [initialFocus]);
  const rootRef = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const updateMoreBelow = () => {
    const el = rootRef.current;
    if (!el) return;
    const next = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setMoreBelow((prev) => (prev === next ? prev : next));
  };
  // Re-check when the box resizes (window, rail, the year's own layout).
  // biome-ignore lint/correctness/useExhaustiveDependencies: updateMoreBelow reads only the ref and a state setter.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    updateMoreBelow();
    const observer = new ResizeObserver(updateMoreBelow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [months]);
  const moveFocus = (next: string) => {
    if (next.slice(0, 4) !== year) return;
    setFocusKey(next);
    // After render, move DOM focus to the new day.
    requestAnimationFrame(() => {
      rootRef.current?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus();
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const day = target.dataset?.day;
    if (!day || event.altKey || event.ctrlKey || event.metaKey) return;
    const weekdayMon = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
    let next: string | null = null;
    if (event.key === "ArrowRight") next = addDays(day, 1);
    else if (event.key === "ArrowLeft") next = addDays(day, -1);
    else if (event.key === "ArrowDown") next = addDays(day, 7);
    else if (event.key === "ArrowUp") next = addDays(day, -7);
    else if (event.key === "Home") next = addDays(day, -weekdayMon);
    else if (event.key === "End") next = addDays(day, 6 - weekdayMon);
    else if (event.key === "PageDown" || event.key === "PageUp") {
      const m = Number(day.slice(5, 7)) - 1 + (event.key === "PageDown" ? 1 : -1);
      if (m >= 0 && m <= 11) {
        const lastDay = new Date(Date.UTC(Number(year), m + 1, 0, 12)).getUTCDate();
        const d = Math.min(Number(day.slice(8, 10)), lastDay);
        next = `${year}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      } else next = day;
    }
    if (next === null) return;
    event.preventDefault();
    // Arrows are ours: keep the calendar's single-key shortcuts from firing too.
    event.stopPropagation();
    moveFocus(next);
  };

  const monthName = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" });
  const dayLong = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  // Monday-first narrow weekday names (2026-12-14 is a Monday).
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    weekday.format(noonOfKey(addDays("2026-12-14", i))),
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-card border border-hairline bg-surface-panel">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow-key navigation between the year's day buttons (roving tabindex); every day is itself a button. */}
      <div
        ref={rootRef}
        onKeyDown={onKeyDown}
        onScroll={updateMoreBelow}
        className="min-h-0 flex-1 overflow-y-auto p-3"
      >
        <ul className="grid grid-cols-1 gap-x-6 gap-y-5 min-[520px]:grid-cols-2 min-[900px]:grid-cols-3 min-[1280px]:grid-cols-4">
          {months.map(({ monthKey, weeks }) => {
            const name = monthName.format(noonOfKey(monthKey));
            return (
              <li key={monthKey} aria-label={name}>
                <h3 className="mb-1">
                  <button
                    type="button"
                    onClick={() => onOpenMonth(monthKey)}
                    aria-label={t("calendar.v2.year.openMonth", { month: name })}
                    className="focus-ring min-h-hit-sm rounded-control px-1 text-role-label text-ink hover:bg-hover"
                  >
                    {name}
                  </button>
                </h3>
                <div className="grid grid-cols-7" aria-hidden="true">
                  {weekdays.map((w, i) => (
                    <span
                      // biome-ignore lint/suspicious/noArrayIndexKey: narrow weekday letters repeat (T, S).
                      key={i}
                      className="text-center text-role-caption text-ink-3"
                    >
                      {w}
                    </span>
                  ))}
                </div>
                <div className="grid grid-cols-7">
                  {weeks.flat().map((day, i) => {
                    if (!day) {
                      // biome-ignore lint/suspicious/noArrayIndexKey: padding cells have no identity.
                      return <span key={`pad-${i}`} aria-hidden="true" />;
                    }
                    const count = counts.get(day) ?? 0;
                    const isToday = day === todayKey;
                    return (
                      <button
                        key={day}
                        type="button"
                        data-day={day}
                        tabIndex={day === focusKey ? 0 : -1}
                        onFocus={() => setFocusKey(day)}
                        onClick={() => onOpenDay(day)}
                        aria-label={t("calendar.v2.openDay", {
                          day: dayLong.format(noonOfKey(day)),
                          count: String(count),
                        })}
                        aria-current={isToday ? "date" : undefined}
                        className="focus-ring group flex min-h-hit-sm flex-col items-center justify-center rounded-control hover:bg-hover"
                      >
                        <span
                          className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full text-role-caption tabular-nums ${
                            isToday
                              ? "bg-accent-solid text-accent-solid-ink"
                              : count > 0
                                ? "font-medium text-ink"
                                : "text-ink-2"
                          }`}
                        >
                          {Number(day.slice(8, 10))}
                        </span>
                        <span
                          aria-hidden="true"
                          className={`mt-px h-1 w-1 rounded-full ${count > 0 ? "bg-accent" : "bg-transparent"}`}
                        />
                      </button>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {/* The months below the fold sit in this box's own scroll; a fade at its
          bottom edge says there is more, and goes once the end is in view. */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-surface-panel to-transparent transition-opacity motion-reduce:transition-none ${
          moreBelow ? "opacity-100" : "opacity-0"
        }`}
      />
    </div>
  );
}
