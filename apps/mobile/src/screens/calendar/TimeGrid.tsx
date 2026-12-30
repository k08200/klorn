/**
 * The day and week time grid (VITE_CALENDAR_GRID): hours down the side, one
 * column a day, all-day events on top and a line at the current time. Reading
 * only: a block opens the event, and nothing is moved or created here.
 */
import { type KeyboardEvent, type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import type { CalendarEventWire } from "../../api/wire";
import { useI18n } from "../../i18n/I18nProvider";
import { useLinkProps } from "../../router/Router";
import {
  allDayOn,
  CALENDAR_MODES,
  type CalendarMode,
  type GridBlock,
  layoutDay,
  MINUTES_PER_DAY,
  nowMinutesOn,
  openingHour,
} from "./grid-model";
import { agendaTime, type DayKey, dayLong, formatter, isPast } from "./model";
import "./time-grid.css";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
/** Rows of all-day events in a week column; past it the last is "+N", which opens the day. */
const WEEK_ALL_DAY = 2;

export interface EventLook {
  color: string;
  source: string;
}

export function ModeSwitch({
  mode,
  onChange,
}: {
  mode: CalendarMode;
  onChange: (mode: CalendarMode) => void;
}) {
  const { t } = useI18n();
  const group = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const at =
      (CALENDAR_MODES.indexOf(mode) + step + CALENDAR_MODES.length) % CALENDAR_MODES.length;
    const next = CALENDAR_MODES[at];
    if (!next) return;
    onChange(next);
    group.current?.querySelectorAll<HTMLElement>("[role=radio]")[at]?.focus();
  };
  const label = {
    list: t("calendar.mode.list"),
    day: t("calendar.mode.day"),
    week: t("calendar.mode.week"),
  };
  return (
    <div
      ref={group}
      className="segmented"
      role="radiogroup"
      aria-label={t("calendar.mode.label")}
      onKeyDown={onKeyDown}
    >
      {CALENDAR_MODES.map((m) => (
        <button
          key={m}
          type="button"
          // biome-ignore lint/a11y/useSemanticElements: the app's segmented control.
          role="radio"
          aria-checked={m === mode}
          tabIndex={m === mode ? 0 : -1}
          className="segmented__item"
          onClick={() => onChange(m)}
        >
          {label[m]}
        </button>
      ))}
    </div>
  );
}

function AllDayChip({ event, look }: { event: CalendarEventWire; look: EventLook }) {
  const { t } = useI18n();
  const { href, ...link } = useLinkProps({ name: "calendar", id: event.id });
  return (
    <a
      className="tgrid__chip"
      style={{ "--src": look.color } as React.CSSProperties}
      aria-label={[event.title, t("calendar.allDay"), look.source].join(", ")}
      href={href}
      {...link}
    >
      {event.title}
    </a>
  );
}

function Block({
  block,
  look,
  now,
  zone,
  selected,
}: {
  block: GridBlock;
  look: EventLook;
  now: Date;
  zone: string;
  selected: boolean;
}) {
  const { t, intlTag } = useI18n();
  const { event } = block;
  const short = block.height < 45;
  const { href, ...link } = useLinkProps({ name: "calendar", id: event.id });
  const time = `${agendaTime(new Date(event.startTime), intlTag, zone)}–${agendaTime(new Date(event.endTime), intlTag, zone)}`;
  const label = [
    event.title,
    time,
    look.source,
    block.overlaps ? t("calendar.grid.overlaps", { title: block.overlaps.title }) : null,
  ];
  return (
    <a
      className="tgrid__block"
      style={
        {
          "--src": look.color,
          "--reach-up": block.reachUp / 60,
          "--reach-down": block.reachDown / 60,
          top: `calc(var(--hour) * ${(block.top - block.reachUp) / 60})`,
          height: `calc(var(--hour) * ${(block.reachUp + block.height + block.reachDown) / 60} - 2px)`,
          left: `${(block.column / block.columns) * 100}%`,
          width: `calc(${100 / block.columns}% - 2px)`,
        } as React.CSSProperties
      }
      data-past={isPast(event, now) || undefined}
      data-selected={selected || undefined}
      data-short={short || undefined}
      aria-current={selected ? "true" : undefined}
      aria-label={label.filter(Boolean).join(", ")}
      href={href}
      {...link}
    >
      <span className="tgrid__face">
        <span className="tgrid__title">{event.title}</span>
        {/* Side by side, a short block has room for its title only. */}
        {short && block.columns > 1 ? null : <span className="tgrid__time">{time}</span>}
      </span>
    </a>
  );
}

export function TimeGrid({
  days,
  events,
  now,
  zone,
  selectedId,
  lookOf,
  onOpenDay,
  scrollTop,
}: {
  /** One day, or the seven of the week. */
  days: DayKey[];
  events: CalendarEventWire[];
  now: Date;
  zone: string;
  selectedId: string | undefined;
  lookOf: (event: CalendarEventWire) => EventLook;
  onOpenDay: (day: DayKey) => void;
  /** Where the reader left it; null opens it at the current hour. */
  scrollTop: RefObject<number | null>;
}) {
  const { t, intlTag } = useI18n();
  const week = days.length > 1;
  // The clock renders this every minute; the layout only follows the events.
  const { columns, allDay } = useMemo(
    () => ({
      columns: days.map((day) => layoutDay(events, day, zone)),
      allDay: days.map((day) => allDayOn(events, day, zone)),
    }),
    [days, events, zone],
  );
  const hours = useMemo(() => {
    const format = formatter(intlTag, {
      hour: "numeric",
      hourCycle: intlTag.startsWith("en") ? "h12" : "h23",
      timeZone: "UTC",
    });
    return HOURS.map((hour) => (hour === 0 ? "" : format.format(hour * 3_600_000)));
  }, [intlTag]);
  const nowAt = days.map((day) => nowMinutesOn(now, day, zone));
  const opening = openingHour(columns, nowAt.find((m) => m !== null) ?? null);
  const body = useRef<HTMLDivElement>(null);
  const firstOpening = useRef(opening);

  // Opens at the hour that matters, or where the reader was before an event.
  // Later data and other days leave the scroll alone.
  useLayoutEffect(() => {
    const grid = body.current;
    // The pane around it: a ref on it is not set yet when this runs.
    const pane = grid?.closest(".cal-scroll");
    if (!pane || !grid) return;
    pane.scrollTop =
      scrollTop.current ?? (grid.offsetHeight * firstOpening.current * 60) / MINUTES_PER_DAY;
  }, [scrollTop]);

  const empty = columns.every((c) => c.length === 0) && allDay.every((c) => c.length === 0);
  return (
    <section
      className="tgrid"
      data-week={week || undefined}
      style={{ "--days": days.length } as React.CSSProperties}
      aria-label={week ? t("calendar.grid.week") : dayLong(days[0] ?? "", intlTag)}
    >
      {empty ? (
        <p className="tgrid__empty" role="status">
          {t(week ? "calendar.grid.emptyWeek" : "calendar.empty")}
        </p>
      ) : null}
      {allDay.some((list) => list.length > 0) ? (
        <div className="tgrid__all">
          <span className="tgrid__all-label">{t("calendar.allDay")}</span>
          {days.map((day, i) => {
            const list = allDay[i] ?? [];
            const shown =
              week && list.length > WEEK_ALL_DAY ? list.slice(0, WEEK_ALL_DAY - 1) : list;
            const more = list.length - shown.length;
            return (
              <ul key={day} className="tgrid__all-day" aria-label={dayLong(day, intlTag)}>
                {shown.map((event) => (
                  <li key={event.id}>
                    <AllDayChip event={event} look={lookOf(event)} />
                  </li>
                ))}
                {more > 0 ? (
                  <li>
                    <button
                      type="button"
                      className="tgrid__more"
                      aria-label={t("calendar.grid.more", {
                        n: more,
                        day: dayLong(day, intlTag),
                      })}
                      onClick={() => onOpenDay(day)}
                    >
                      +{more}
                    </button>
                  </li>
                ) : null}
              </ul>
            );
          })}
        </div>
      ) : null}
      <div className="tgrid__body" ref={body}>
        <div className="tgrid__hours" aria-hidden="true">
          {HOURS.map((hour) => (
            <span key={hour} className="tgrid__hour">
              {hours[hour]}
            </span>
          ))}
        </div>
        {days.map((day, i) => {
          const minute = nowAt[i] ?? null;
          return (
            <div key={day} className="tgrid__col">
              {week ? (
                // A miss beside a narrow block opens the day, where it is full
                // width. The strip's day does the same for a keyboard or a reader.
                <button
                  type="button"
                  className="tgrid__open"
                  tabIndex={-1}
                  aria-hidden="true"
                  onClick={() => onOpenDay(day)}
                />
              ) : null}
              {minute !== null ? (
                <span
                  className="tgrid__now"
                  role="img"
                  aria-label={t("calendar.now", { time: agendaTime(now, intlTag, zone) })}
                  style={{ top: `calc(var(--hour) * ${minute / 60})` }}
                />
              ) : null}
              <ul aria-label={dayLong(day, intlTag)}>
                {(columns[i] ?? []).map((block) => (
                  <li key={block.event.id}>
                    <Block
                      block={block}
                      look={lookOf(block.event)}
                      now={now}
                      zone={zone}
                      selected={block.event.id === selectedId}
                    />
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
