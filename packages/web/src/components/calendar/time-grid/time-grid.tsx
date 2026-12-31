"use client";

/**
 * TimeGrid (calendar.md §5.1, §6) — Day / 3-day / Week on a time axis.
 *
 *  - An hour is 48px (30-minute rows of 24px), so a working day fits one
 *    screen; scrolled to the earlier of 07:00 and the first event once the
 *    scroller has its real height; a Now line
 *    (accent, 1px + dot) on today. Times are read in the display zone.
 *  - Overlapping events sit side by side (layout.ts); ⚠ marks them.
 *  - A click on an empty slot, or a press-and-drag down a column, opens the
 *    composer for that span. Nothing is ever created by dragging alone: the
 *    composer is always the confirm step, and New event (or `c`) does the same
 *    from the keyboard (WCAG 2.5.7 — no drag-only action).
 *  - Keyboard: the events form one tab stop (roving tabindex). ↑/↓ go to the
 *    previous / next event of the day, ←/→ to the nearest event of the
 *    neighbouring day, Home/End to the first / last; Enter or Space opens it.
 */

import Link from "next/link";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useT } from "../../../lib/i18n";
import { ContextMenu } from "../../ui/context-menu";
import type { MenuSection } from "../../ui/menu";
import { EventBlock } from "../event-block";
import { deadlineHref, hourLabel, type MailDeadline, OFFER_MINUTES } from "../people-week";
import { formatHhMm, noonOfKey } from "../zoned-time";
import {
  allDayEventsFor,
  type GridEventInput,
  layoutDays,
  nowMinutes,
  type PositionedEvent,
  snapSlot,
} from "./layout";

/** px per minute: an hour is 48px (founder 2026-12-18: a week was not readable at a glance at 96px). */
export const PX_PER_MINUTE = 0.8;
const DAY_PX = 1440 * PX_PER_MINUTE;
const SCROLL_TO_MINUTES = 7 * 60;
/** PEOPLE_HOME opens on the working day, its first line just under the header. */
const FLAT_SCROLL_TO_MINUTES = 9 * 60;
const FLAT_TOP_ROOM_MINUTES = 15;

export interface GridEvent extends GridEventInput {
  title: string;
  readOnly: boolean;
  draft?: boolean;
}

export interface TimeGridProps<E extends GridEvent> {
  days: readonly string[];
  events: readonly E[];
  timeZone: string;
  todayKey: string;
  now: Date;
  selectedId: string | null;
  colorOf: (event: E) => string | null;
  /** The accessible name of a block. */
  describe: (event: E, positioned: PositionedEvent<E> | null) => string;
  /** "15:00–15:30" in the display zone. */
  timeLabel: (event: E) => string;
  onOpen: (event: E) => void;
  /** A span picked on the grid: minutes from local midnight of `dayKey`. */
  onCreate?: (dayKey: string, startMin: number, endMin: number) => void;
  /** Alt+↑/↓ on an editable event: move it by `deltaMin` (keyboard alternative to dragging). */
  onNudge?: (event: E, deltaMin: number) => void;
  /** Weekday + date headers link to the day view. */
  onOpenDay?: (dayKey: string) => void;
  /**
   * An event's right-click / Shift+F10 menu (mail.md §12 W6, platform §5);
   * null or absent = the browser's own menu, as before.
   */
  contextMenu?: (event: E) => { label: string; sections: MenuSection[] } | null;
  /** PEOPLE_HOME: flat blocks in one colour, and the mail deadlines between them. */
  flat?: { deadlines: readonly MailDeadline[]; deadlineLabel: (item: MailDeadline) => string };
}

interface DragState {
  dayKey: string;
  from: number;
  to: number;
  pointerId: number;
}

/** The height of a deadline's words, in minutes of the grid. */
const DUE_WORDS_MINUTES = 35;

/** A mail's deadline: an outlined day, or a line at its hour. It opens the mail. */
function DueMark({
  item,
  label,
  style,
  above = false,
}: {
  item: MailDeadline;
  label: string;
  style?: CSSProperties;
  above?: boolean;
}) {
  const props = {
    title: item.title,
    style,
    "data-calendar-event": "",
    "data-testid": "calendar-deadline",
    "data-urgent": item.urgent || undefined,
    "data-above": above || undefined,
    className: item.minutes === null ? "ph-cal-due-day" : "ph-cal-due",
  };
  const words = <span>{label}</span>;
  if (!item.emailId) return <div {...props}>{words}</div>;
  return (
    <Link {...props} href={deadlineHref(item.emailId)} className={`${props.className} focus-ring`}>
      {words}
    </Link>
  );
}

/** A time a mail offers: the outline of an hour that is not agreed. It opens the mail. */
function OfferMark({
  item,
  label,
  left,
  width,
}: {
  item: MailDeadline;
  label: string;
  /** Per cent of the day's column. */
  left: number;
  width: number;
}) {
  const at = item.minutes ?? 0;
  return (
    <Link
      href={deadlineHref(item.emailId ?? "")}
      title={label}
      aria-label={label}
      data-calendar-event=""
      data-testid="calendar-offer"
      className="ph-cal-offer focus-ring"
      style={{
        top: at * PX_PER_MINUTE + 1,
        height: Math.min(OFFER_MINUTES, 1440 - at) * PX_PER_MINUTE - 2,
        left: `calc(${left}% + 2px)`,
        width: `calc(${width}% - 4px)`,
      }}
    >
      <span>{item.title.replace(/[?？]$/, "")}?</span>
      <span>{item.name}</span>
    </Link>
  );
}

export function TimeGrid<E extends GridEvent>({
  days,
  events,
  timeZone,
  todayKey,
  now,
  selectedId,
  colorOf,
  describe,
  timeLabel,
  onOpen,
  onCreate,
  onNudge,
  onOpenDay,
  contextMenu,
  flat,
}: TimeGridProps<E>) {
  const { t, locale } = useT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const layout = useMemo(() => layoutDays(events, days, timeZone), [events, days, timeZone]);
  const allDay = useMemo(
    () => new Map(days.map((d) => [d, allDayEventsFor(events, d, timeZone)])),
    [events, days, timeZone],
  );
  const due = flat?.deadlines.filter((item) => days.includes(item.dayKey)) ?? [];
  const dueDays = due.filter((item) => item.minutes === null);
  const hasAllDay = dueDays.length > 0 || [...allDay.values()].some((list) => list.length > 0);

  // Roving focus over the positioned blocks, in column then time order.
  const order = useMemo(() => {
    const list: Array<{ id: string; dayIndex: number; top: number }> = [];
    days.forEach((day, dayIndex) => {
      for (const p of layout.get(day) ?? []) list.push({ id: p.event.id, dayIndex, top: p.top });
    });
    return list;
  }, [days, layout]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const activeId =
    (focusId && order.some((o) => o.id === focusId) ? focusId : null) ??
    (selectedId && order.some((o) => o.id === selectedId) ? selectedId : null) ??
    order[0]?.id ??
    null;
  const blockRefs = useRef(new Map<string, HTMLButtonElement>());

  // Open on the working day, not at midnight: the earlier of 07:00 and the
  // first timed event in view. Set once the scroller is shorter than the day —
  // on mount the flex parent may not have constrained it yet, and a scrollTop
  // set then clamps to 0 (founder report 2026-12-18: the week opened at 00:00).
  const isFlat = flat !== undefined;
  const firstEventMin = useMemo(() => {
    let first = isFlat ? FLAT_SCROLL_TO_MINUTES : SCROLL_TO_MINUTES;
    for (const list of layout.values()) for (const p of list) first = Math.min(first, p.top);
    return first;
  }, [layout, isFlat]);
  // A deadline or an offered time before that hour must not open under the header.
  const firstDueMin = Math.min(
    ...due.flatMap((item) =>
      item.minutes === null ? [] : [item.minutes - (item.offer ? 0 : DUE_WORDS_MINUTES)],
    ),
  );
  // What is still due today must be in sight as well, also when a notice at the
  // bottom takes room later on. Minutes of the first and the last of them.
  const ahead = due.flatMap((item) =>
    item.minutes === null ||
    item.offer ||
    item.dayKey !== todayKey ||
    item.minutes < (nowMinutes(now, item.dayKey, timeZone) ?? 0)
      ? []
      : [item.minutes],
  );
  const aheadFrom = Math.min(...ahead);
  const aheadTo = Math.max(...ahead);
  const headRef = useRef<HTMLDivElement>(null);
  /** Where this grid put itself; null until it has. */
  const placedAt = useRef<number | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const place = () => {
      if (el.scrollHeight <= el.clientHeight) return;
      const room = isFlat ? FLAT_TOP_ROOM_MINUTES : 30;
      let top = Math.max(0, (Math.min(firstEventMin, firstDueMin) - room) * PX_PER_MINUTE);
      // In a low window the grid keeps its least height and runs on below the page's
      // edge: only what can be seen of it counts, and nothing under a notice.
      const main = el.closest("main");
      const page = main
        ? main.getBoundingClientRect().bottom -
          (Number.parseFloat(getComputedStyle(main).paddingBottom) || 0)
        : window.innerHeight;
      const seen = Math.min(page, window.innerHeight) - el.getBoundingClientRect().top;
      const head = headRef.current?.offsetHeight ?? 0;
      const hours = (seen > head + 40 ? Math.min(seen, el.clientHeight) : el.clientHeight) - head;
      // Down as far as the last one due today needs, but never past the first one
      // due today. Today's win over an early one another day shows.
      const down = Math.min(
        Math.min(aheadTo + DUE_WORDS_MINUTES, 1440) * PX_PER_MINUTE - hours,
        (aheadFrom - DUE_WORDS_MINUTES) * PX_PER_MINUTE,
      );
      const lower = ahead.length > 0 && down > top;
      if (lower) top = down;
      if (placedAt.current !== null) {
        // The mail's times can come after the events; a grid the user scrolled stays.
        const untouched = Math.abs(el.scrollTop - placedAt.current) < 1;
        const earlier = firstDueMin < firstEventMin && top < placedAt.current;
        if (!untouched || !(earlier || (lower && top > placedAt.current))) return;
      }
      el.scrollTop = top;
      placedAt.current = el.scrollTop;
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(el);
    if (headRef.current) observer.observe(headRef.current);
    return () => observer.disconnect();
  }, [firstEventMin, firstDueMin, isFlat, ahead.length, aheadFrom, aheadTo]);

  const moveFocus = (id: string | undefined) => {
    if (!id) return;
    setFocusId(id);
    blockRefs.current.get(id)?.focus();
  };

  const onBlockKey = (event: KeyboardEvent<HTMLButtonElement>, item: E, dayIndex: number) => {
    const index = order.findIndex((o) => o.id === item.id);
    if (index === -1) return;
    const current = order[index];
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      if (onNudge && !item.readOnly && !item.draft) {
        event.preventDefault();
        onNudge(item, event.key === "ArrowUp" ? -15 : 15);
      }
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let target: string | undefined;
    switch (event.key) {
      case "ArrowDown":
        target = order[index + 1]?.dayIndex === dayIndex ? order[index + 1].id : undefined;
        break;
      case "ArrowUp":
        target = order[index - 1]?.dayIndex === dayIndex ? order[index - 1].id : undefined;
        break;
      case "ArrowRight":
      case "ArrowLeft": {
        const step = event.key === "ArrowRight" ? 1 : -1;
        for (let d = dayIndex + step; d >= 0 && d < days.length; d += step) {
          const candidates = order.filter((o) => o.dayIndex === d);
          if (candidates.length > 0) {
            target = candidates.reduce((best, o) =>
              Math.abs(o.top - current.top) < Math.abs(best.top - current.top) ? o : best,
            ).id;
            break;
          }
        }
        break;
      }
      case "Home":
        target = order[0]?.id;
        break;
      case "End":
        target = order[order.length - 1]?.id;
        break;
      default:
        return;
    }
    event.preventDefault();
    moveFocus(target);
  };

  // ── Pointer: click or drag down an empty column to pick a span ──────────
  const [drag, setDrag] = useState<DragState | null>(null);
  const minutesAt = (event: PointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1439, (event.clientY - rect.top) / PX_PER_MINUTE));
  };
  const onColumnDown = (event: PointerEvent<HTMLElement>, dayKey: string) => {
    if (!onCreate || event.button !== 0) return;
    if ((event.target as HTMLElement).closest("[data-calendar-event]")) return;
    const start = snapSlot(minutesAt(event), 15, 15);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({ dayKey, from: start, to: start + 30, pointerId: event.pointerId });
  };
  const onColumnMove = (event: PointerEvent<HTMLElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const at = snapSlot(minutesAt(event), 15, 0) + 15;
    setDrag({ ...drag, to: Math.max(drag.from + 15, Math.min(1440, at)) });
  };
  const onColumnUp = (event: PointerEvent<HTMLElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDrag(null);
    onCreate?.(drag.dayKey, drag.from, drag.to);
  };

  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  const dayNum = new Intl.DateTimeFormat(locale, { day: "numeric", timeZone: "UTC" });
  const dayLong = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  const columns = `${flat ? "var(--ph-cal-hours)" : "3.5rem"} repeat(${days.length}, minmax(0, 1fr))`;

  return (
    <div
      ref={scrollRef}
      data-cal-scroll
      className={
        flat
          ? "ph-cal-grid relative min-h-0 flex-1 overflow-y-auto"
          : "relative min-h-0 flex-1 overflow-y-auto rounded-card border border-hairline bg-surface-panel"
      }
    >
      {/* Day headers and all-day row stay on top while the hours scroll. */}
      <div ref={headRef} className="sticky top-0 z-20 bg-surface-panel">
        <div
          className={flat ? "ph-cal-days" : "grid border-b border-hairline"}
          style={{ gridTemplateColumns: columns }}
        >
          <div aria-hidden="true" />
          {days.map((day) => {
            const isToday = day === todayKey;
            const label = `${dayLong.format(noonOfKey(day))}${isToday ? `, ${t("calendar.v2.today")}` : ""}`;
            return (
              <div key={day} className={flat ? undefined : "flex justify-center py-1.5"}>
                <button
                  type="button"
                  onClick={() => onOpenDay?.(day)}
                  aria-label={label}
                  aria-current={isToday ? "date" : undefined}
                  className={
                    flat
                      ? "ph-cal-day focus-ring"
                      : "focus-ring flex min-h-hit-sm items-baseline gap-1.5 rounded-control px-2 text-role-label text-ink-2 hover:bg-hover"
                  }
                >
                  <span>{weekday.format(noonOfKey(day))}</span>
                  <span
                    className={
                      flat
                        ? "ph-cal-date"
                        : `inline-flex min-w-6 justify-center rounded-full px-1 tabular-nums ${
                            isToday ? "bg-accent-solid text-accent-solid-ink" : "text-ink"
                          }`
                    }
                  >
                    {flat ? Number(day.slice(8)) : dayNum.format(noonOfKey(day))}
                  </span>
                </button>
              </div>
            );
          })}
        </div>

        {/* All-day row */}
        {hasAllDay && (
          <div
            className={flat ? "ph-cal-allday" : "grid border-b border-hairline"}
            style={{ gridTemplateColumns: columns }}
          >
            <div
              className={flat ? "ph-cal-hour" : "px-1 py-1 text-right text-role-caption text-ink-3"}
            >
              {t("calendar.v2.allDay")}
            </div>
            {days.map((day) => (
              <ul
                key={day}
                className={flat ? "ph-cal-cell" : "flex min-w-0 flex-col gap-0.5 px-0.5 py-1"}
              >
                {flat &&
                  dueDays
                    .filter((item) => item.dayKey === day)
                    .map((item) => (
                      <li key={item.key} className="min-w-0">
                        <DueMark item={item} label={flat.deadlineLabel(item)} />
                      </li>
                    ))}
                {(allDay.get(day) ?? []).map((event) => {
                  const color = colorOf(event) ?? "var(--color-accent)";
                  return (
                    <li key={event.id} className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpen(event)}
                        aria-label={describe(event, null)}
                        data-past={event.readOnly || day < todayKey || undefined}
                        data-selected={event.id === selectedId || undefined}
                        className={
                          flat
                            ? "ph-cal-event ph-cal-event-day focus-ring"
                            : "focus-ring flex w-full min-h-hit-sm items-center gap-1 truncate rounded-chip border-l-[3px] px-1.5 text-left text-role-caption text-ink hover:bg-hover"
                        }
                        style={
                          flat
                            ? undefined
                            : {
                                borderLeftColor: color,
                                backgroundColor: `color-mix(in srgb, ${color} 12%, var(--color-surface-panel))`,
                              }
                        }
                      >
                        <span className="truncate">{event.title || t("common.untitled")}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ))}
          </div>
        )}
      </div>

      {/* Time axis */}
      <div className="grid" style={{ gridTemplateColumns: columns, height: DAY_PX }}>
        <div aria-hidden="true" className="relative">
          {Array.from({ length: 23 }, (_, i) => i + 1).map((hour) => (
            <span
              key={hour}
              className={
                flat
                  ? "ph-cal-hour absolute"
                  : "absolute right-1.5 -translate-y-1/2 text-role-caption tabular-nums text-ink-3"
              }
              style={{ top: hour * 60 * PX_PER_MINUTE }}
            >
              {flat ? hourLabel(hour, locale) : formatHhMm(hour * 60)}
            </span>
          ))}
        </div>
        {days.map((day, dayIndex) => {
          const positioned = layout.get(day) ?? [];
          const nowAt = nowMinutes(now, day, timeZone);
          return (
            <section
              key={day}
              aria-label={dayLong.format(noonOfKey(day))}
              className={`relative border-l border-hairline ${onCreate ? "cursor-cell" : ""}`}
              onPointerDown={(e) => onColumnDown(e, day)}
              onPointerMove={onColumnMove}
              onPointerUp={onColumnUp}
              onPointerCancel={() => setDrag(null)}
            >
              {/* Hour and half-hour lines */}
              {Array.from({ length: flat ? 24 : 48 }, (_, i) => (flat ? i * 2 : i)).map((slot) => (
                <div
                  key={slot}
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-x-0 border-t ${
                    slot % 2 === 0 ? "border-hairline" : "border-dashed border-hairline/60"
                  }`}
                  style={{ top: slot * 30 * PX_PER_MINUTE }}
                />
              ))}
              {drag?.dayKey === day && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-1 rounded-chip border border-dashed border-focus bg-selected"
                  style={{
                    top: drag.from * PX_PER_MINUTE,
                    height: (drag.to - drag.from) * PX_PER_MINUTE,
                  }}
                />
              )}
              {positioned.map((p) => {
                const width = 100 / p.columns;
                const heightPx = p.height * PX_PER_MINUTE - 2;
                // An offered time covers the right half where this block has its words.
                const beside =
                  p.columns === 1 &&
                  due.some((o) => {
                    const from = o.minutes ?? 0;
                    return (
                      o.offer &&
                      o.dayKey === day &&
                      from < p.top + OFFER_MINUTES &&
                      from + OFFER_MINUTES > p.top
                    );
                  });
                const menu = contextMenu?.(p.event) ?? null;
                const block = (
                  <EventBlock
                    key={`${p.event.id}:${day}`}
                    buttonRef={(el) => {
                      if (el) blockRefs.current.set(p.event.id, el);
                      else blockRefs.current.delete(p.event.id);
                    }}
                    title={p.event.title || t("common.untitled")}
                    timeLabel={timeLabel(p.event)}
                    ariaLabel={describe(p.event, p)}
                    color={colorOf(p.event)}
                    heightPx={heightPx}
                    style={{
                      top: p.top * PX_PER_MINUTE + 1,
                      height: heightPx,
                      left: `calc(${p.column * width}% + 2px)`,
                      width: `calc(${width}% - 4px)`,
                    }}
                    overlaps={p.overlaps}
                    readOnly={p.event.readOnly}
                    draft={p.event.draft}
                    selected={p.event.id === selectedId}
                    tabIndex={p.event.id === activeId ? 0 : -1}
                    onOpen={() => onOpen(p.event)}
                    onFocus={() => setFocusId(p.event.id)}
                    onKeyDown={(e) => onBlockKey(e, p.event, dayIndex)}
                    draftLabel={t("calendar.v2.draft")}
                    readOnlyLabel={t("calendar.v2.readOnly")}
                    flat={flat && { past: Date.parse(p.event.endTime) <= now.getTime(), beside }}
                  />
                );
                // `contents`: the menu's wrapper adds no box, so the block keeps
                // its absolute place in the day column.
                return menu ? (
                  <ContextMenu
                    key={`${p.event.id}:${day}`}
                    label={menu.label}
                    sections={menu.sections}
                    className="contents"
                  >
                    {block}
                  </ContextMenu>
                ) : (
                  block
                );
              })}
              {nowAt !== null && (
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-x-0 z-10 ${
                    flat ? "ph-cal-now" : "border-t border-accent"
                  }`}
                  style={{ top: nowAt * PX_PER_MINUTE }}
                >
                  {!flat && (
                    <span className="absolute -top-1 -left-1 size-2 rounded-full bg-accent" />
                  )}
                </div>
              )}
              {flat &&
                due
                  .filter((item) => item.dayKey === day && item.minutes !== null)
                  .map((item) => {
                    const at = item.minutes ?? 0;
                    if (item.offer) {
                      const meets = (from: number, to: number) =>
                        from < at + OFFER_MINUTES && to > at;
                      const peers = due.filter((o) => {
                        const from = o.minutes ?? 0;
                        return o.offer && o.dayKey === day && meets(from, from + OFFER_MINUTES);
                      });
                      // An event at the hour of any of them keeps the left half; they share the rest.
                      const busy = peers.some((o) => {
                        const from = o.minutes ?? 0;
                        return positioned.some(
                          (p) => p.top < from + OFFER_MINUTES && p.top + p.height > from,
                        );
                      });
                      const start = busy ? 50 : 0;
                      const width = (100 - start) / peers.length;
                      return (
                        <OfferMark
                          key={item.key}
                          item={item}
                          label={flat.deadlineLabel(item)}
                          left={start + peers.indexOf(item) * width}
                          width={width}
                        />
                      );
                    }
                    // The words go above the line when an event, or the day's end, is under it.
                    const under =
                      at > 1440 - DUE_WORDS_MINUTES ||
                      positioned.some(
                        (p) => p.top < at + DUE_WORDS_MINUTES && p.top + p.height > at,
                      );
                    return (
                      <DueMark
                        key={item.key}
                        item={item}
                        label={flat.deadlineLabel(item)}
                        style={{ top: at * PX_PER_MINUTE }}
                        above={under}
                      />
                    );
                  })}
            </section>
          );
        })}
      </div>
    </div>
  );
}

export default TimeGrid;
