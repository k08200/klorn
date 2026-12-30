/**
 * Calendar's year (VITE_CALENDAR_GRID): twelve small months, the days with
 * events marked. On a phone a day is smaller than a fingertip, so the whole
 * month is the button and the days in it are only a picture; it opens the month,
 * where a day can be picked.
 */
import { useEffect, useRef } from "react";
import { useI18n } from "../../i18n/I18nProvider";
import {
  type DayKey,
  dayOfMonth,
  monthGridOf,
  monthTitle,
  sameMonth,
  weekStartsOn,
  yearMonths,
} from "./model";
import "./year-grid.css";

export function YearGrid({
  selected,
  today,
  busy,
  onOpenMonth,
}: {
  selected: DayKey;
  today: DayKey;
  /** Days with events; null while they are not known. */
  busy: ReadonlySet<DayKey> | null;
  onOpenMonth: (month: DayKey) => void;
}) {
  const { t, intlTag } = useI18n();
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // In braces: newer engines return a promise, which React would take for a clean-up.
    current.current?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <ul className="year" aria-label={t("calendar.yearGrid")}>
      {yearMonths(selected).map((month) => {
        const { month: name } = monthTitle(month, intlTag);
        const days = monthGridOf(month, weekStartsOn(intlTag));
        const count = busy ? days.filter((d) => sameMonth(d, month) && busy.has(d)).length : null;
        return (
          <li key={month}>
            <button
              ref={sameMonth(month, selected) ? current : undefined}
              type="button"
              className="year__month"
              data-current={sameMonth(month, today) || undefined}
              aria-current={sameMonth(month, today) ? "date" : undefined}
              aria-label={
                count === null ? name : `${name}, ${t("calendar.yearDays", { n: String(count) })}`
              }
              onClick={() => onOpenMonth(month)}
            >
              <span className="year__name">{name}</span>
              <span className="year__days" aria-hidden="true">
                {days.map((day) => (
                  <span
                    key={day}
                    className="year__day"
                    data-today={(day === today && sameMonth(day, month)) || undefined}
                    data-busy={(sameMonth(day, month) && busy?.has(day)) || undefined}
                  >
                    {sameMonth(day, month) ? dayOfMonth(day) : ""}
                  </span>
                ))}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
