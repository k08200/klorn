/**
 * Calendar (Calendar artboard): the month as a large title, a week strip you
 * swipe between weeks, and the selected day's agenda across every connected
 * calendar — source legend, current-time line, past events dimmed, conflicts
 * with a hand-off to the assistant. An event opens in the detail pane (or on
 * its own on phones); the selection lives in the route (/calendar/:id).
 *
 * Writes: only "New event" and a team free slot, both through the confirm
 * card and POST /api/calendar. Linked calendars are read-only mirrors.
 */
import type { InboxPurpose } from "@klorn/contract";
import { type TouchEvent, useEffect, useMemo, useRef, useState } from "react";
import { isApiError } from "../../api/client";
import { useInboxes, useMe } from "../../api/queries";
import {
  useCalendarEvent,
  useCalendarRange,
  useCalendarYear,
  useLinkedCalendars,
  useTeams,
} from "../../api/queries-hub";
import type { CalendarEventWire, EventDraftWire } from "../../api/wire";
import { CALENDAR_GRID, EVENT_EDIT } from "../../config";
import { formatRelativeFromNow } from "../../i18n/format";
import { useI18n } from "../../i18n/I18nProvider";
import { ListDetail } from "../../layout/ListDetail";
import { openExternal } from "../../platform/external";
import { kv } from "../../platform/kv";
import { safeMeetingHref } from "../../platform/meeting-link";
import { useLinkProps, useRouter } from "../../router/Router";
import { Icon } from "../../ui/Icon";
import { EmptyState, OfflineBanner, ProblemState, SkeletonRows } from "../../ui/StateView";
import { useNow } from "../../ui/useNow";
import { useOnline } from "../../ui/useOnline";
import { handOffToAssistant } from "../assistant/handoff";
import { isKnownZone, isOngoing, meetingService } from "../today/model";
import { EventActions } from "./EventActions";
import { eventEndDay } from "./edit-model";
import { type CalendarMode, isCalendarMode } from "./grid-model";
import {
  addDays,
  addMonths,
  agendaTime,
  busyDays,
  type Conflict,
  conflictsOf,
  type DayKey,
  dayKeyOf,
  dayLong,
  dayOfMonth,
  eventDayKey,
  eventsOnDay,
  isPast,
  legendOf,
  monthGridOf,
  monthTitle,
  nowLineIndex,
  overlapOf,
  sameMonth,
  sourceOf,
  timesOn,
  weekdayLong,
  weekdayShort,
  weekOf,
  weekRange,
  weekStartsOn,
} from "./model";
import { NewEventSheet } from "./NewEventSheet";
import { RsvpBar } from "./RsvpBar";
import { legendName, purposeOfLinked, sourceColor, sourceName } from "./sources";
import { TeamFreeSheet } from "./TeamFreeSheet";
import { ModeSwitch, TimeGrid } from "./TimeGrid";
import { YearGrid } from "./YearGrid";
import "./calendar.css";

/** Where the picked view (list, day, week) is kept on this device. */
const MODE_KEY = "klorn.calendar.mode";

const NO_EVENTS: CalendarEventWire[] = [];

function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Everything a row needs to name and colour its source. */
function useSourceContext() {
  const inboxes = useInboxes().data?.inboxes ?? [];
  const linked = useLinkedCalendars("google").data ?? null;
  const primaryPurpose: InboxPurpose | null =
    inboxes.find((i) => i.kind === "primary")?.purpose ?? null;
  return {
    primaryPurpose,
    purposeOf: (e: CalendarEventWire): InboxPurpose | null =>
      e.sourceAccountId && (e.provider ?? "GOOGLE") === "GOOGLE"
        ? purposeOfLinked(e.sourceAccountId, linked, inboxes)
        : null,
    /** The same, for a legend entry (a linked Google calendar keyed by its account id). */
    purposeOfSource: (key: string, provider: string): InboxPurpose | null =>
      key !== "primary" && provider === "GOOGLE" ? purposeOfLinked(key, linked, inboxes) : null,
  };
}

// ── Header + week strip ─────────────────────────────────────────────────────

function WeekStrip({
  days,
  selected,
  today,
  busy,
  onSelect,
  onShift,
}: {
  days: DayKey[];
  selected: DayKey;
  today: DayKey;
  busy: Set<DayKey>;
  onSelect: (day: DayKey) => void;
  onShift: (weeks: number) => void;
}) {
  const { t, intlTag } = useI18n();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: TouchEvent) => {
    const p = e.touches[0];
    touch.current = p ? { x: p.clientX, y: p.clientY } : null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const start = touch.current;
    const p = e.changedTouches[0];
    touch.current = null;
    if (!start || !p) return;
    const dx = p.clientX - start.x;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(p.clientY - start.y) * 1.5) {
      onShift(dx < 0 ? 1 : -1);
    }
  };
  return (
    <div className="week" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <button type="button" className="week__shift" onClick={() => onShift(-1)}>
        <Icon name="chevronLeft" size={20} strokeWidth={2} label={t("calendar.prevWeek")} />
      </button>
      <ul className="week__days" aria-label={t("calendar.week")}>
        {days.map((day) => {
          const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
          const weekend = weekday === 0 || weekday === 6;
          const isToday = day === today;
          const isSelected = day === selected;
          return (
            <li key={day}>
              <button
                type="button"
                className="week__day"
                data-today={isToday || undefined}
                data-selected={isSelected || undefined}
                data-weekend={weekend || undefined}
                aria-pressed={isSelected}
                aria-current={isToday ? "date" : undefined}
                aria-label={`${dayLong(day, intlTag)}${busy.has(day) ? `, ${t("calendar.busy")}` : ""}`}
                onClick={() => onSelect(day)}
              >
                <span className="week__dow">{weekdayShort(day, intlTag)}</span>
                <span className="week__num">{dayOfMonth(day)}</span>
                <span className="week__dot" data-on={busy.has(day) || undefined} />
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="week__shift" onClick={() => onShift(1)}>
        <Icon name="chevronRight" size={20} strokeWidth={2} label={t("calendar.nextWeek")} />
      </button>
    </div>
  );
}

function MonthGrid({
  days,
  selected,
  today,
  busy,
  onSelect,
  onShift,
}: {
  days: DayKey[];
  selected: DayKey;
  today: DayKey;
  busy: Set<DayKey>;
  onSelect: (day: DayKey) => void;
  onShift: (months: number) => void;
}) {
  const { t, intlTag } = useI18n();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: TouchEvent) => {
    const p = e.touches[0];
    touch.current = p ? { x: p.clientX, y: p.clientY } : null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const start = touch.current;
    const p = e.changedTouches[0];
    touch.current = null;
    if (!start || !p) return;
    const dx = p.clientX - start.x;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(p.clientY - start.y) * 1.5) {
      onShift(dx < 0 ? 1 : -1);
    }
  };
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  return (
    <div className="month" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <button type="button" className="week__shift" onClick={() => onShift(-1)}>
        <Icon name="chevronLeft" size={20} strokeWidth={2} label={t("calendar.prevMonth")} />
      </button>
      <table className="month__grid" aria-label={t("calendar.monthGrid")}>
        <thead>
          <tr>
            {(weeks[0] ?? []).map((day) => (
              <th key={day} scope="col" className="month__dow">
                {weekdayShort(day, intlTag)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((day) => {
                const isToday = day === today;
                const isSelected = day === selected;
                return (
                  <td key={day}>
                    <button
                      type="button"
                      className="month__day"
                      data-today={isToday || undefined}
                      data-selected={isSelected || undefined}
                      data-outside={!sameMonth(day, selected) || undefined}
                      aria-pressed={isSelected}
                      aria-current={isToday ? "date" : undefined}
                      aria-label={`${dayLong(day, intlTag)}${busy.has(day) ? `, ${t("calendar.busy")}` : ""}`}
                      onClick={() => onSelect(day)}
                    >
                      <span className="month__num">{dayOfMonth(day)}</span>
                      <span className="week__dot" data-on={busy.has(day) || undefined} />
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="week__shift" onClick={() => onShift(1)}>
        <Icon name="chevronRight" size={20} strokeWidth={2} label={t("calendar.nextMonth")} />
      </button>
    </div>
  );
}

/** Above the year: its number, the years beside it, and today. */
function YearHeader({
  selected,
  today,
  onToday,
  onShift,
}: {
  selected: DayKey;
  today: DayKey;
  onToday: () => void;
  onShift: (years: number) => void;
}) {
  const { t, intlTag } = useI18n();
  const { year } = monthTitle(selected, intlTag);
  return (
    <div className="cal-head__row">
      <h1 className="cal-head__month">
        <span className="sr-only">{t("tab.calendar")} · </span>
        {year}
      </h1>
      <div className="cal-head__actions">
        {year !== today.slice(0, 4) ? (
          <button type="button" className="cal-head__today" onClick={onToday}>
            {t("calendar.jumpToday")}
          </button>
        ) : null}
        <button type="button" className="cal-head__shift" onClick={() => onShift(-1)}>
          <Icon name="chevronLeft" size={20} strokeWidth={2} label={t("calendar.prevYear")} />
        </button>
        <button type="button" className="cal-head__shift" onClick={() => onShift(1)}>
          <Icon name="chevronRight" size={20} strokeWidth={2} label={t("calendar.nextYear")} />
        </button>
      </div>
    </div>
  );
}

function CalendarHeader({
  selected,
  today,
  onToday,
  teamAvailable,
  onTeam,
  onNew,
  view,
  onToggleView,
  onYear,
}: {
  selected: DayKey;
  today: DayKey;
  onToday: () => void;
  view: "week" | "month";
  onToggleView: () => void;
  onYear: () => void;
  teamAvailable: boolean;
  onTeam: () => void;
  onNew: () => void;
}) {
  const { t, intlTag } = useI18n();
  const { month, year } = monthTitle(selected, intlTag);
  return (
    <div className="cal-head__row">
      <div className="cal-head__titles">
        <span className="cal-head__year">
          {CALENDAR_GRID ? (
            <button type="button" className="cal-head__to-year" onClick={onYear}>
              <Icon name="chevronLeft" size={16} strokeWidth={2.2} />
              {year}
              <span className="sr-only"> · {t("calendar.yearView")}</span>
            </button>
          ) : (
            year
          )}
          {selected !== today ? (
            <button type="button" className="cal-head__today" onClick={onToday}>
              {t("calendar.jumpToday")}
            </button>
          ) : null}
        </span>
        <h1 className="cal-head__month">
          <button
            type="button"
            className="cal-head__month-btn"
            aria-expanded={view === "month"}
            onClick={onToggleView}
          >
            <span className="sr-only">{t("tab.calendar")} · </span>
            {month}
            <span className="sr-only"> · {t("calendar.monthView")}</span>
            <span className="cal-head__chevron" data-open={view === "month" || undefined}>
              <Icon name="chevronDown" size={20} strokeWidth={2.2} />
            </span>
          </button>
        </h1>
      </div>
      <div className="cal-head__actions">
        {teamAvailable ? (
          <button type="button" className="team-pill" onClick={onTeam}>
            <Icon name="people" size={16} strokeWidth={1.9} />
            {t("calendar.team.button")}
          </button>
        ) : null}
        <button type="button" className="round-button" onClick={onNew}>
          <span className="round-button__face">
            <Icon name="plus" size={18} strokeWidth={2.2} label={t("calendar.new.title")} />
          </span>
        </button>
      </div>
    </div>
  );
}

// ── Agenda ──────────────────────────────────────────────────────────────────

function AgendaRow({
  event,
  day,
  now,
  zone,
  conflict,
  selected,
  showNowBefore,
  ctx,
}: {
  event: CalendarEventWire;
  day: DayKey;
  now: Date;
  zone: string;
  conflict: Conflict | undefined;
  selected: boolean;
  showNowBefore: boolean;
  ctx: ReturnType<typeof useSourceContext>;
}) {
  const { t, intlTag } = useI18n();
  const { navigate } = useRouter();
  const link = useLinkProps({ name: "calendar", id: event.id });
  const source = sourceOf(event, ctx.primaryPurpose);
  const color = sourceColor(source, ctx.purposeOf(event));
  const past = isPast(event, now);
  const times = event.allDay ? null : timesOn(event, day, zone);
  const service = meetingService(event.meetingLink);
  const meta = [sourceName(source, t), service ?? event.location].filter(Boolean).join(" · ");
  return (
    <li className="agenda__item">
      {showNowBefore ? <NowLine now={now} zone={zone} /> : null}
      <div
        className="agenda__row"
        data-past={past || undefined}
        data-conflict={conflict ? true : undefined}
        data-selected={selected || undefined}
      >
        <span className="agenda__time">
          {times?.from ? (
            <>
              <span className="agenda__start">{agendaTime(times.from, intlTag, zone)}</span>
              <span className="agenda__end">
                {agendaTime(new Date(event.endTime), intlTag, zone)}
              </span>
            </>
          ) : (
            // Since an earlier day: until when, or all of this one.
            <span className={times?.until ? "agenda__end" : "agenda__start"}>
              {times?.until
                ? t("calendar.until", { time: agendaTime(times.until, intlTag, zone) })
                : t("calendar.allDay")}
            </span>
          )}
        </span>
        <span className="agenda__bar" style={{ background: color }} aria-hidden="true" />
        <span className="agenda__text">
          <a className="agenda__title" {...link} aria-current={selected ? "true" : undefined}>
            {event.title}
          </a>
          {meta ? <span className="agenda__meta">{meta}</span> : null}
          {conflict ? (
            <button
              type="button"
              className="conflict-chip"
              onClick={() => {
                handOffToAssistant({
                  text: t("calendar.conflict.ask", {
                    a: event.title,
                    b: conflict.with.title,
                  }),
                });
                navigate({ name: "assistant", section: "chat" });
              }}
            >
              <Icon name="alert" size={14} strokeWidth={2} />
              {t("calendar.conflict.chip", { title: conflict.with.title })}
            </button>
          ) : null}
        </span>
      </div>
    </li>
  );
}

function NowLine({ now, zone }: { now: Date; zone: string }) {
  const { t, intlTag } = useI18n();
  const time = agendaTime(now, intlTag, zone);
  return (
    <div className="now-line" role="img" aria-label={t("calendar.now", { time })}>
      <span className="now-line__time">{time}</span>
      <span className="now-line__rule" />
    </div>
  );
}

function Agenda({
  day,
  today,
  events,
  now,
  zone,
  selectedId,
  ctx,
}: {
  day: DayKey;
  today: DayKey;
  events: CalendarEventWire[];
  now: Date;
  zone: string;
  selectedId: string | undefined;
  ctx: ReturnType<typeof useSourceContext>;
}) {
  const { t, intlTag } = useI18n();
  const dayEvents = eventsOnDay(events, day, zone);
  const conflicts = conflictsOf(dayEvents);
  const line = nowLineIndex(dayEvents, day, now, zone);
  const legend = legendOf(dayEvents.length ? dayEvents : events, ctx.primaryPurpose);
  const heading =
    day === today
      ? t("calendar.todayHeading", { weekday: weekdayLong(day, intlTag) })
      : dayLong(day, intlTag);
  return (
    <section className="agenda" aria-labelledby="agenda-h">
      <div className="agenda__head">
        <h2 id="agenda-h" className="section-label agenda__heading">
          {heading}
        </h2>
        {legend.length ? (
          <ul className="legend" aria-label={t("calendar.legend")}>
            {legend.map((s) => (
              <li key={s.key} className="legend__item" title={sourceName(s, t)}>
                <span
                  className="legend__swatch"
                  style={{ background: sourceColor(s, ctx.purposeOfSource(s.key, s.provider)) }}
                  aria-hidden="true"
                />
                {legendName(s, t)}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {dayEvents.length === 0 ? (
        <EmptyState tone="neutral" icon="calendar" title={t("calendar.empty")} />
      ) : (
        <ol className="agenda__list card">
          {dayEvents.map((event, i) => (
            <AgendaRow
              key={event.id}
              event={event}
              day={day}
              now={now}
              zone={zone}
              conflict={conflicts.get(event.id)}
              selected={event.id === selectedId}
              showNowBefore={line === i}
              ctx={ctx}
            />
          ))}
          {line === dayEvents.length ? (
            <li className="agenda__item agenda__item--end">
              <NowLine now={now} zone={zone} />
            </li>
          ) : null}
        </ol>
      )}
    </section>
  );
}

// ── Detail ──────────────────────────────────────────────────────────────────

function EventDetail({
  id,
  cached,
  events,
  now,
  zone,
  ctx,
  onMoved,
}: {
  id: string;
  cached: CalendarEventWire | undefined;
  events: CalendarEventWire[];
  now: Date;
  zone: string;
  ctx: ReturnType<typeof useSourceContext>;
  onMoved: (day: DayKey) => void;
}) {
  const { t, intlTag } = useI18n();
  const { navigate } = useRouter();
  const query = useCalendarEvent(id, cached);
  const event = query.data;
  const back = (
    <button type="button" className="detail-back" onClick={() => navigate({ name: "calendar" })}>
      <Icon name="chevronLeft" size={24} strokeWidth={2.2} />
      {t("tab.calendar")}
    </button>
  );
  if (!event) {
    return (
      <div className="screen event-detail">
        {back}
        {query.isError ? (
          isApiError(query.error) && query.error.status === 404 ? (
            <EmptyState tone="neutral" icon="calendar" title={t("calendar.detail.gone")} />
          ) : (
            <ProblemState kind="error" onRetry={() => void query.refetch()} />
          )
        ) : (
          <SkeletonRows rows={2} />
        )}
      </div>
    );
  }
  const source = sourceOf(event, ctx.primaryPurpose);
  const color = sourceColor(source, ctx.purposeOf(event));
  const service = meetingService(event.meetingLink);
  // An invite's link is attacker-controlled: only what safeMeetingHref passes opens.
  const joinHref = safeMeetingHref(event.meetingLink);
  const day = eventDayKey(event, zone);
  const other = overlapOf(events, event.id);
  const conflict = other ? { with: other } : null;
  const start = new Date(event.startTime);
  const status = isPast(event, now)
    ? t("calendar.detail.ended")
    : isOngoing(event, now)
      ? t("calendar.detail.now")
      : formatRelativeFromNow(start, now, intlTag);
  const endDay = eventEndDay(event, zone);
  const from = agendaTime(start, intlTag, zone);
  const until = agendaTime(new Date(event.endTime), intlTag, zone);
  const when = event.allDay
    ? `${dayLong(day, intlTag)}${endDay === day ? "" : ` – ${dayLong(endDay, intlTag)}`} · ${t("calendar.allDay")}`
    : endDay === day
      ? `${dayLong(day, intlTag)} · ${from}–${until}`
      : `${dayLong(day, intlTag)} ${from} – ${dayLong(endDay, intlTag)} ${until}`;
  return (
    <article className="screen event-detail" aria-labelledby="event-h">
      {back}
      <div className="event-detail__body">
        <span className="event-detail__source">
          <span className="legend__swatch" style={{ background: color }} aria-hidden="true" />
          {sourceName(source, t)}
          {event.readOnly ? (
            <span className="event-detail__ro">· {t("calendar.detail.readOnlyShort")}</span>
          ) : null}
        </span>
        <h1 id="event-h" className="event-detail__title">
          {event.title}
        </h1>
        <p className="event-detail__when">
          {when}
          <span className="event-detail__status">{status}</span>
        </p>
        {event.location ? (
          <p className="event-detail__line">
            <Icon name="pin" size={18} />
            {event.location}
          </p>
        ) : null}
        {joinHref ? (
          <button
            type="button"
            className="button button--primary event-detail__join"
            onClick={() => void openExternal(joinHref)}
          >
            <Icon name="video" size={18} />
            {service ? t("calendar.detail.joinWith", { service }) : t("calendar.detail.join")}
          </button>
        ) : null}
        <RsvpBar event={event} past={isPast(event, now)} />
        {conflict ? (
          <section className="event-detail__conflict">
            <span className="event-detail__conflict-title">
              <Icon name="alert" size={16} strokeWidth={2} />
              {t("calendar.detail.conflict", {
                title: conflict.with.title,
                time: `${agendaTime(new Date(conflict.with.startTime), intlTag, zone)}–${agendaTime(new Date(conflict.with.endTime), intlTag, zone)}`,
              })}
            </span>
            <button
              type="button"
              className="button button--quiet"
              onClick={() => {
                handOffToAssistant({
                  text: t("calendar.conflict.ask", { a: event.title, b: conflict.with.title }),
                });
                navigate({ name: "assistant", section: "chat" });
              }}
            >
              <Icon name="assistant" size={16} />
              {t("calendar.conflict.cta")}
            </button>
          </section>
        ) : null}
        {event.description ? (
          <p className="event-detail__description selectable">{event.description}</p>
        ) : null}
        {EVENT_EDIT ? (
          <EventActions key={event.id} event={event} zone={zone} onMoved={onMoved} />
        ) : null}
        {event.readOnly ? (
          <p className="event-detail__note">
            <Icon name="lock" size={16} />
            {t("calendar.detail.readOnly", { source: sourceName(source, t) })}
          </p>
        ) : null}
      </div>
    </article>
  );
}

// ── Screen ──────────────────────────────────────────────────────────────────

export function CalendarScreen({ id }: { id?: string }) {
  const { t, intlTag } = useI18n();
  const online = useOnline();
  const now = useNow();
  const me = useMe();
  const userZone = me.data?.timezone;
  const zone = isKnownZone(userZone) ? userZone : deviceZone();
  const today = dayKeyOf(now, zone);
  const [selected, setSelected] = useState<DayKey>(today);
  const [sheet, setSheet] = useState<"new" | "team" | null>(null);
  const [view, setView] = useState<"week" | "month" | "year">("week");
  const [teamDraft, setTeamDraft] = useState<EventDraftWire | null>(null);
  const [mode, setMode] = useState<CalendarMode>("list");
  const gridTop = useRef<number | null>(null);
  const picked = useRef(false);

  useEffect(() => {
    if (!CALENDAR_GRID) return;
    void kv.getItem(MODE_KEY).then((stored) => {
      if (!picked.current && isCalendarMode(stored)) setMode(stored);
    });
  }, []);

  const showMode = (next: CalendarMode) => {
    gridTop.current = null;
    setMode(next);
  };
  const pickMode = (next: CalendarMode) => {
    picked.current = true;
    showMode(next);
    // The week's columns need the strip above them, not the month.
    if (next === "week") setView("week");
    void kv.setItem(MODE_KEY, next);
  };
  /** A day of the week grid opens as a day; the week stays the picked view. */
  const openDay = (day: DayKey) => {
    setSelected(day);
    if (mode === "week") showMode("day");
  };

  const year = view === "year" ? selected.slice(0, 4) : null;
  /** The days on screen under the year, which reads its own. */
  const days = useMemo(() => {
    const firstDay = weekStartsOn(intlTag);
    return view === "month" ? monthGridOf(selected, firstDay) : weekOf(selected, firstDay);
  }, [selected, intlTag, view]);
  const gridDays = useMemo(() => (mode === "week" ? days : [selected]), [mode, days, selected]);
  const range = useMemo(() => weekRange(days, zone), [days, zone]);
  const events = useCalendarRange(range.start, range.end, year === null);
  const yearDays = useCalendarYear(year, zone);
  const shown = year ? yearDays : events;
  const teams = useTeams(me.data?.teamMode !== false);
  const ctx = useSourceContext();
  const list = events.data ?? NO_EVENTS;
  const busy = useMemo(() => busyDays(list, days, zone), [list, days, zone]);
  const openMonth = (month: DayKey) => {
    if (sameMonth(month, today)) setSelected(today);
    else if (!sameMonth(month, selected)) setSelected(month);
    // Seven columns cannot sit under a month.
    if (mode === "week") showMode("day");
    setView("month");
  };
  const cached = id ? list.find((e) => e.id === id) : undefined;

  // A deep link to an event (Today's "View") selects that event's day once.
  const jumped = useRef<string | null>(null);
  useEffect(() => {
    if (!id || jumped.current === id || !cached) return;
    jumped.current = id;
    setSelected(eventDayKey(cached, zone));
  }, [id, cached, zone]);

  const offline = shown.isError && isApiError(shown.error) && shown.error.isOffline;
  const agenda = (
    <div className="cal-pane" data-grid={mode === "list" ? undefined : mode}>
      <header className="cal-head">
        {year ? (
          <YearHeader
            selected={selected}
            today={today}
            onToday={() => setSelected(today)}
            onShift={(years) => setSelected((d) => addMonths(d, years * 12))}
          />
        ) : (
          <>
            <CalendarHeader
              selected={selected}
              today={today}
              onToday={() => setSelected(today)}
              teamAvailable={Array.isArray(teams.data)}
              onTeam={() => setSheet("team")}
              onNew={() => {
                setTeamDraft(null);
                setSheet("new");
              }}
              view={view === "month" ? "month" : "week"}
              onToggleView={() => {
                // Seven columns cannot sit under a month: the picked day does.
                if (view === "week" && mode === "week") showMode("day");
                setView(view === "month" ? "week" : "month");
              }}
              onYear={() => {
                gridTop.current = null;
                setView("year");
              }}
            />
            {view === "month" ? (
              <MonthGrid
                days={days}
                selected={selected}
                today={today}
                busy={busy}
                onSelect={setSelected}
                onShift={(months) => setSelected((d) => addMonths(d, months))}
              />
            ) : (
              <WeekStrip
                days={days}
                selected={selected}
                today={today}
                busy={busy}
                onSelect={openDay}
                onShift={(weeks) => setSelected((d) => addDays(d, weeks * 7))}
              />
            )}
            {CALENDAR_GRID ? <ModeSwitch mode={mode} onChange={pickMode} /> : null}
          </>
        )}
      </header>
      <div
        key={year ? "year" : "days"}
        className="cal-scroll"
        onScroll={(e) => {
          if (mode !== "list" && !year) gridTop.current = e.currentTarget.scrollTop;
        }}
      >
        {!online || (offline && shown.data) ? <OfflineBanner /> : null}
        {year ? (
          <>
            {yearDays.isError && !yearDays.data ? (
              <ProblemState
                kind={offline ? "offline" : "error"}
                onRetry={() => void yearDays.refetch()}
              />
            ) : null}
            <YearGrid
              selected={selected}
              today={today}
              busy={yearDays.data ?? null}
              onOpenMonth={openMonth}
            />
          </>
        ) : events.data && mode !== "list" ? (
          <TimeGrid
            key={mode}
            days={gridDays}
            events={list}
            now={now}
            zone={zone}
            selectedId={id}
            lookOf={(event) => {
              const source = sourceOf(event, ctx.primaryPurpose);
              return {
                color: sourceColor(source, ctx.purposeOf(event)),
                source: sourceName(source, t),
              };
            }}
            onOpenDay={openDay}
            scrollTop={gridTop}
          />
        ) : events.data ? (
          <Agenda
            day={selected}
            today={today}
            events={list}
            now={now}
            zone={zone}
            selectedId={id}
            ctx={ctx}
          />
        ) : events.isError ? (
          <ProblemState
            kind={offline ? "offline" : "error"}
            onRetry={() => void events.refetch()}
          />
        ) : (
          <div aria-busy="true">
            <SkeletonRows rows={3} label={t("state.loading")} />
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <ListDetail
        list={agenda}
        detail={
          id ? (
            <EventDetail
              id={id}
              cached={cached}
              events={list}
              now={now}
              zone={zone}
              ctx={ctx}
              onMoved={setSelected}
            />
          ) : null
        }
        emptyDetail={
          <div className="screen pane-empty">
            <EmptyState tone="neutral" icon="calendar" title={t("calendar.detail.pick")} />
          </div>
        }
        listLabel={t("calendar.agendaLabel")}
        detailLabel={t("calendar.detail.label")}
      />
      <NewEventSheet
        open={sheet === "new"}
        onClose={() => setSheet(null)}
        day={selected}
        zone={zone}
        now={now}
        initialDraft={teamDraft}
        onCreated={(draft) => setSelected(eventDayKey(draft, zone))}
      />
      {Array.isArray(teams.data) ? (
        <TeamFreeSheet
          open={sheet === "team"}
          onClose={() => setSheet(null)}
          teams={teams.data}
          zone={zone}
          now={now}
          onDraft={(draft) => {
            setTeamDraft(draft);
            setSheet("new");
          }}
        />
      ) : null}
    </>
  );
}
