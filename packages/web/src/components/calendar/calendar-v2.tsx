"use client";

/**
 * Calendar v2 (calendar.md §4–§7, CALENDAR_V2; Find a time behind
 * SCHEDULING_PANEL). Rendered by app/calendar/page.tsx only while
 * `user.calendarV2` is true; with the flag off the older month page is untouched.
 *
 * Layout: header (‹ › Today, the range, Day · Week · Month · Year · Schedule
 * (3 days too on a narrow calendar),
 * Find a time, the one primary New event) · NL bar · left rail (≥1200px: Up
 * next, mini month, Calendars) · the view · the peek beside it (≥1200px) or as
 * a dialog. Default view by width: Week (Mon–Fri under 1000px), 3 days under
 * 840px, Agenda on a phone (README §2.1). Sync is automatic (no Sync button).
 *
 * Calendar keys (only while focus is inside the calendar — WCAG 2.1.4; never
 * with a modifier, while typing, or right after `g` so the global `g c` / `g t`
 * sequences keep working): t today · j/n next · k/p previous · d w m y a x and
 * 1 2 3 5 6 views (VIEW_KEYS) · c New event (the NL bar) · f Find a time ·
 * Shift+J join the next meeting when it starts within 5 minutes · Esc closes
 * the peek.
 */

import type { SuggestedSlotWire } from "@klorn/contract";
import { useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { askContextForEvent } from "../../lib/actions/ask-about";
import { useAskAbout } from "../../lib/actions/use-ask-about";
import { isComposingEvent, isTypingTarget } from "../../lib/hotkeys";
import { useT } from "../../lib/i18n";
import { safeMeetingHref } from "../../lib/meeting-link";
import { subjectTopic } from "../../lib/people-topic";
import { captureClientError } from "../../lib/sentry";
import { useFillMain } from "../../lib/use-fill-main";
import { useMediaQuery } from "../../lib/use-media-query";
import { useDisplayTimeZone } from "../../lib/use-time-zone";
import { usePeopleHome } from "../people-home/people-state";
import Button from "../ui/button";
import Dialog from "../ui/dialog";
import SegmentedControl from "../ui/segmented-control";
import { CalendarsList, MiniMonth, UpNext } from "./calendar-rail";
import {
  type CalendarEventV2,
  deleteEvent,
  type ParsedEvent,
  type SavedEvent,
  updateEvent,
  useCalendarEvents,
  useCalendarList,
  useUpNext,
} from "./calendar-v2-api";
import {
  type CalendarClientFlags,
  colorMap,
  eventAccountLabel,
  eventColor,
  HIDDEN_STORAGE_KEY,
  isEventHidden,
  parseHidden,
  railAccounts,
  serializeHidden,
  toggleHidden,
  writableCalendars,
} from "./calendars-model";
import {
  buildWriteBody,
  type ComposerDraft,
  draftForEvent,
  draftForSpan,
  emptyDraft,
  writeErrorKey,
} from "./composer/composer-model";
import { EventComposerDialog } from "./composer/event-composer";
import { allDayRange } from "./day-keys";
import { EventPeek } from "./event-peek";
import { FindATimePanel } from "./find-a-time/find-a-time-panel";
import { AgendaView, MonthView } from "./list-views";
import { formatTime } from "./month-utils";
import { NlBar } from "./nl-bar";
import { dueTime, type MailDeadline, mailDeadlines, mailOffers, spanTitle } from "./people-week";
import { layoutDays, overlapCount, type PositionedEvent } from "./time-grid/layout";
import { TimeGrid } from "./time-grid/time-grid";
import { joinableSoon } from "./up-next-model";
import {
  type CalendarViewKind,
  openingView,
  PHONE_MAX,
  RAIL_MIN,
  rangeForDays,
  rangeTitle,
  segmentViews,
  shiftAnchor,
  VIEW_KEYS,
  viewStorageKey,
  visibleDays,
  workWeekForWidth,
} from "./view-model";
import { YearView } from "./year-view";
import { addDays, dayKeyIn, noonOfKey, zonedInstant } from "./zoned-time";

type ViewEvent = CalendarEventV2 & { readOnly: boolean };

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(() =>
    typeof window === "undefined" ? 1280 : window.innerWidth,
  );
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * The time, new at every full minute, as a clock shows it, and at once when the
 * page is seen again: a hidden tab or a sleeping computer holds its timers, and
 * the Now line stood where it was left.
 */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let id = 0;
    const next = () => {
      window.clearTimeout(id);
      id = window.setTimeout(show, 60_000 - (Date.now() % 60_000));
    };
    const show = () => {
      setNow(new Date());
      next();
    };
    const seen = () => {
      if (document.visibilityState === "visible") show();
    };
    next();
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("focus", seen);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("focus", seen);
    };
  }, []);
  return now;
}

function readStoredView(width: number): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(viewStorageKey(width));
  } catch {
    // Storage blocked: the width decides.
    return null;
  }
}

interface Status {
  text: string;
  undoId?: string;
}

export function CalendarV2({ flags }: { flags: CalendarClientFlags }) {
  const { t, locale } = useT();
  // B4 (chat-assistant.md §12): an event's right-click menu can hand it to the
  // Assistant panel; without the panel (SHELL_V3 + CHAT_PANEL_V2) there is no menu.
  const askAbout = useAskAbout();
  const timeZone = useDisplayTimeZone();
  const queryClient = useQueryClient();
  const now = useNow();
  const todayKey = dayKeyIn(now, timeZone);
  const [rootRef, width] = useWidth<HTMLDivElement>();
  // Rail and up (≥ 37.5rem) the calendar fills <main>'s room exactly; the
  // class's `100dvh - 4rem` overshot <main>'s 72px bottom clearance by 8px,
  // so the page scrolled. Below the rail it is `h-auto` and <main> scrolls.
  const railUp = useMediaQuery("(min-width: 37.5rem)");
  const fillHeight = useFillMain(railUp, rootRef, 512);
  const nlRef = useRef<HTMLInputElement>(null);
  const people = usePeopleHome();

  // ── View state ──────────────────────────────────────────────────────────
  const [anchor, setAnchor] = useState(todayKey);
  const [chosenView, setChosenView] = useState<CalendarViewKind | null>(null);
  const view = chosenView ?? openingView(readStoredView(width), width);
  const days = useMemo(
    () => visibleDays(view, anchor, workWeekForWidth(width), people !== null),
    [view, anchor, width, people !== null],
  );
  const range = useMemo(() => rangeForDays(days, timeZone), [days, timeZone]);
  const wide = width >= RAIL_MIN;
  // PEOPLE_HOME: the week has the whole sheet; the rail and the bar open on a click.
  const [tools, setTools] = useState(false);
  const showRail = people ? tools : wide;
  const step = (direction: 1 | -1) =>
    setAnchor((a) =>
      people && view === "week"
        ? addDays(a, days.length * direction)
        : shiftAnchor(view, a, direction),
    );

  // ── Data ────────────────────────────────────────────────────────────────
  const eventsQuery = useCalendarEvents(range.start, range.end);
  const calendarsQuery = useCalendarList();
  const upNext = useUpNext();
  const accounts = useMemo(() => railAccounts(calendarsQuery.data), [calendarsQuery.data]);
  const colors = useMemo(() => colorMap(accounts), [accounts]);
  const writable = useMemo(() => writableCalendars(accounts), [accounts]);

  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      setHidden(parseHidden(window.localStorage.getItem(HIDDEN_STORAGE_KEY)));
    } catch {
      // Storage blocked: everything stays shown.
    }
  }, []);
  const onToggleCalendar = (key: string) => {
    setHidden((prev) => {
      const next = toggleHidden(prev, key);
      try {
        window.localStorage.setItem(HIDDEN_STORAGE_KEY, serializeHidden(next));
      } catch {
        // Not persisted; the toggle still applies to this visit.
      }
      return next;
    });
  };

  const events: ViewEvent[] = useMemo(
    () =>
      (eventsQuery.data ?? [])
        .filter((e) => !isEventHidden(e, hidden))
        .map((e) => ({ ...e, readOnly: e.readOnly === true })),
    [eventsQuery.data, hidden],
  );
  // The Year view shows busy dots only: no per-day layout for 365 days.
  const layout = useMemo(
    () => layoutDays(events, view === "year" ? [] : days, timeZone),
    [events, view, days, timeZone],
  );
  const overlaps = overlapCount(layout);
  const conflictIds = useMemo(() => {
    const ids = new Set<string>();
    for (const list of layout.values()) for (const p of list) if (p.overlaps) ids.add(p.event.id);
    return ids;
  }, [layout]);
  const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);

  // ── Labels ──────────────────────────────────────────────────────────────
  const timeLabel = useCallback(
    (e: CalendarEventV2) =>
      `${formatTime(new Date(e.startTime), timeZone, locale)}–${formatTime(new Date(e.endTime), timeZone, locale)}`,
    [timeZone, locale],
  );
  const whenLabel = (e: CalendarEventV2) => {
    if (e.allDay) {
      // D1: an all-day event's days are its UTC dates, not the display zone's.
      const range = allDayRange(e, timeZone);
      if (range) {
        const dayOf = new Intl.DateTimeFormat(locale, {
          weekday: "long",
          month: "long",
          day: "numeric",
          timeZone: "UTC",
        });
        const last = addDays(range.endExclusive, -1);
        const span =
          last === range.first
            ? dayOf.format(noonOfKey(range.first))
            : `${dayOf.format(noonOfKey(range.first))} – ${dayOf.format(noonOfKey(last))}`;
        return `${span} · ${t("calendar.v2.allDay")}`;
      }
    }
    const day = new Intl.DateTimeFormat(locale, {
      weekday: "long",
      month: "long",
      day: "numeric",
      timeZone,
    }).format(new Date(e.startTime));
    return e.allDay ? `${day} · ${t("calendar.v2.allDay")}` : `${day} · ${timeLabel(e)}`;
  };
  const describe = (e: ViewEvent, p?: PositionedEvent<ViewEvent> | null) => {
    const parts = [e.title || t("common.untitled"), whenLabel(e)];
    const account = eventAccountLabel(e, accounts) ?? e.sourceLabel;
    if (account) parts.push(account);
    const others = (p?.overlapsWith ?? []).map((id) => byId.get(id)?.title).filter(Boolean);
    if (others.length > 0) parts.push(t("calendar.v2.overlapsWith", { titles: others.join(", ") }));
    else if (!p && conflictIds.has(e.id)) parts.push(t("calendar.v2.overlaps"));
    if (e.readOnly) parts.push(t("calendar.v2.readOnly"));
    return parts.join(", ");
  };
  const colorOf = (e: CalendarEventV2) => eventColor(e, colors);

  // ── Selection, composer, panels ─────────────────────────────────────────
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;
  const [composer, setComposer] = useState<ComposerDraft | null>(null);
  // A new key per opening, so the form starts from the draft it was opened with.
  const [composerKey, setComposerKey] = useState(0);
  const openComposer = (draft: ComposerDraft) => {
    setComposerKey((k) => k + 1);
    setComposer(draft);
  };
  const [finding, setFinding] = useState(false);
  // No room beside the view on a phone: Find a time takes its place.
  const findFills = finding && flags.schedulingPanel && width < PHONE_MAX;
  const [status, setStatus] = useState<Status | null>(null);
  const undoTimer = useRef<number | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["calendar"] });

  const announce = (next: Status | null) => {
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    setStatus(next);
    if (next?.undoId) {
      // Undo is offered for 6 seconds (calendar.md §6.1), then the line stays without it.
      undoTimer.current = window.setTimeout(
        () => setStatus((s) => (s ? { text: s.text } : s)),
        6000,
      );
    }
  };
  useEffect(
    () => () => {
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
    },
    [],
  );

  const openNew = (draft?: ComposerDraft) => {
    setFinding(false);
    openComposer(draft ?? emptyDraft(now, timeZone));
  };

  const onSaved = (event: SavedEvent, draft: ComposerDraft) => {
    setComposer(null);
    const where =
      writable.find(
        (c) =>
          c.ref &&
          event.calendarRef &&
          c.ref.account === event.calendarRef.account &&
          c.ref.calendarId === event.calendarRef.calendarId,
      )?.name ?? null;
    const text = event.invitesSent
      ? t("calendar.v2.savedInvited", { title: event.title })
      : where
        ? t("calendar.v2.savedTo", { title: event.title, calendar: where })
        : t("calendar.v2.saved", { title: event.title });
    announce({ text, undoId: draft.eventId ? undefined : event.id });
    setSelectedId(event.id);
    void refresh();
  };

  const undoCreate = async (id: string) => {
    announce(null);
    try {
      await deleteEvent(id);
      announce({ text: t("calendar.v2.undone") });
      setSelectedId(null);
    } catch (err) {
      captureClientError(err, { scope: "calendar.v2.undo" });
      announce({ text: t(writeErrorKey(err)) });
    }
    void refresh();
  };

  const onDelete = async (event: CalendarEventV2) => {
    try {
      await deleteEvent(event.id);
      setSelectedId(null);
      announce({ text: t("calendar.v2.deleted", { title: event.title || t("common.untitled") }) });
    } catch (err) {
      captureClientError(err, { scope: "calendar.v2.delete" });
      announce({ text: t(writeErrorKey(err)) });
    }
    void refresh();
  };

  // Alt+↑/↓: move an editable event 15 minutes (the keyboard path for a drag).
  const onNudge = async (event: ViewEvent, deltaMin: number) => {
    const base = draftForEvent(event, timeZone);
    const minutes = Number(base.start.slice(0, 2)) * 60 + Number(base.start.slice(3)) + deltaMin;
    const start = zonedInstant(base.date, minutes, timeZone);
    const moved = draftForSpan(
      start,
      new Date(start.getTime() + base.durationMin * 60_000),
      timeZone,
      { ...base },
    );
    const body = buildWriteBody({ ...moved, eventId: event.id }, base);
    if (!body) return;
    try {
      await updateEvent(event.id, body);
      announce({ text: t("calendar.v2.moved", { title: event.title, time: moved.start }) });
    } catch (err) {
      announce({ text: t(writeErrorKey(err)) });
    }
    void refresh();
  };

  const onParsed = (text: string, parsed: ParsedEvent | null) => {
    if (parsed) {
      const start = new Date(parsed.startTime);
      const end = new Date(parsed.endTime);
      if (Number.isFinite(start.getTime()) && Number.isFinite(end.getTime())) {
        openNew(
          draftForSpan(start, end, timeZone, {
            title: parsed.title || text,
            location: parsed.location ?? "",
          }),
        );
        return;
      }
    }
    openNew({ ...emptyDraft(now, timeZone), title: text.slice(0, 200) });
  };

  const onFindDraft = (slot: SuggestedSlotWire, emails: string[]) => {
    openNew(
      draftForSpan(new Date(slot.start), new Date(slot.end), timeZone, {
        guests: emails,
        sendInvites: false,
      }),
    );
  };

  // Picked by name: also what the next visit opens on. Opening a day or a month
  // from another view (below) is navigation and is not remembered.
  const goView = (next: CalendarViewKind) => {
    setChosenView(next);
    try {
      window.localStorage.setItem(viewStorageKey(width), next);
    } catch {
      // Not persisted; the view still applies to this visit.
    }
  };
  const openMonth = (monthKey: string) => {
    setAnchor(monthKey);
    setChosenView("month");
  };
  const openDay = (dayKey: string) => {
    setAnchor(dayKey);
    setChosenView("day");
  };

  // ── Keys (only while focus is inside the calendar) ─────────────────────
  const lastKey = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const previous = lastKey.current;
    lastKey.current = { key: event.key, at: Date.now() };
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isComposingEvent(event.nativeEvent) || isTypingTarget(event.target as HTMLElement)) return;
    if (composer || document.querySelector("[aria-modal='true']")) return;
    // `g` then a letter is a global go-to sequence (lib/hotkeys.ts): not ours.
    if (previous.key === "g" && Date.now() - previous.at < 1000) return;
    const key = event.key;
    let handled = true;
    if (key === "t") setAnchor(todayKey);
    else if (key === "j" || key === "n") step(1);
    else if (key === "k" || key === "p") step(-1);
    else if (key === "c") {
      // The bar has to be on the page before it can take focus.
      flushSync(() => setTools(true));
      nlRef.current?.focus();
    } else if (key === "f" && flags.schedulingPanel) setFinding(true);
    else if (key === "J") {
      const next = upNext.data?.events[0];
      const href = next ? safeMeetingHref(next.joinUrl) : null;
      if (next && href && joinableSoon(next, now))
        window.open(href, "_blank", "noopener,noreferrer");
      else if (next) setSelectedId(next.id);
    } else if (key === "Escape" && selectedId) setSelectedId(null);
    else if (VIEW_KEYS[key]) goView(VIEW_KEYS[key]);
    else handled = false;
    if (handled) event.preventDefault();
  };

  // Land focus in the calendar so its keys work, unless something else has it.
  useEffect(() => {
    if (document.activeElement === document.body) rootRef.current?.focus({ preventScroll: true });
  }, [rootRef]);

  // Day · Week · Month · Year · Schedule; 3 days only on a narrow calendar (R12).
  const viewLabels: Record<CalendarViewKind, string> = {
    day: t("calendar.v2.view.day"),
    "3day": t("calendar.v2.view.3day"),
    week: t("calendar.v2.view.week"),
    month: t("calendar.v2.view.month"),
    year: t("calendar.v2.view.year"),
    agenda: t("calendar.v2.view.schedule"),
  };
  const viewSegments = segmentViews(width, view).map((id) => ({ id, label: viewLabels[id] }));

  // R8: the range query keeps the previous range's events while the next one
  // loads, so the view never blanks. "Gathering…" is only the very first load.
  const firstLoad = eventsQuery.isLoading;
  const refetchingRange = eventsQuery.isFetching && eventsQuery.isPlaceholderData;

  const peek = selected && (
    <EventPeek
      event={selected}
      whenLabel={whenLabel(selected)}
      accountLabel={eventAccountLabel(selected, accounts) ?? selected.sourceLabel ?? null}
      color={colorOf(selected)}
      overlapsWith={[...layout.values()]
        .flat()
        .filter((p) => p.event.id === selected.id)
        .flatMap((p) => p.overlapsWith)
        .map((id) => byId.get(id)?.title || t("common.untitled"))}
      onClose={() => setSelectedId(null)}
      onEdit={() => {
        openComposer(draftForEvent(selected, timeZone));
      }}
      onDelete={() => onDelete(selected)}
    />
  );

  const deadlines = useMemo(
    () =>
      people
        ? [
            ...mailOffers(
              people.waiting.flatMap((person) =>
                person.mails.map((mail) => ({
                  ...mail,
                  title: subjectTopic(mail.title) ?? mail.title,
                  name: person.name,
                })),
              ),
              timeZone,
            ),
            ...mailDeadlines(
              [
                ...people.waiting.flatMap((person) =>
                  person.mails.map((mail) => ({ ...mail, name: person.name })),
                ),
                ...people.deadlines.map((item) => ({ ...item, name: null })),
              ],
              todayKey,
              timeZone,
            ),
          ]
        : [],
    [people, todayKey, timeZone],
  );
  const deadlineLabel = (item: MailDeadline) => {
    if (item.offer) {
      const time = dueTime(item.at, item.minutes ?? 0, locale, timeZone);
      return t("calendar.v2.offer", { name: item.name ?? "", time, title: item.title });
    }
    const words = item.name ? t("calendar.v2.due.reply", { name: item.name }) : item.title;
    return item.minutes === null
      ? words
      : `${words} ${dueTime(item.at, item.minutes, locale, timeZone)}`;
  };

  const commonView = {
    days,
    events,
    timeZone,
    todayKey,
    colorOf,
    timeLabel,
    conflicts: conflictIds,
    onOpen: (e: ViewEvent) => setSelectedId(e.id),
    onOpenDay: openDay,
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the calendar's single-key shortcuts listen on its region (WCAG 2.1.4: active only while focus is inside); every action also has a button.
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      style={
        fillHeight === undefined
          ? undefined
          : { height: `calc(${fillHeight}px + var(--cal-below, 0px))` }
      }
      className={`flex h-[calc(100dvh-4rem)] min-h-[32rem] flex-col gap-3 outline-none max-rail:h-auto ${
        people ? "ph-cal" : "p-pane"
      }`}
    >
      <header className={people ? "ph-cal-head" : "flex flex-wrap items-center gap-2"}>
        <h1 className="sr-only">{t("nav.calendar")}</h1>
        <div className={people ? "ph-cal-step" : "flex items-center gap-1"}>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => step(-1)}
            aria-label={t("calendar.v2.prev")}
          >
            ‹
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => step(1)}
            aria-label={t("calendar.v2.next")}
          >
            ›
          </Button>
          <Button
            variant={people ? "ghost" : "secondary"}
            size="sm"
            onClick={() => setAnchor(todayKey)}
          >
            {t("calendar.v2.today")}
          </Button>
        </div>
        <h2
          className={people ? "ph-cal-title" : "min-w-0 truncate text-role-head text-ink"}
          aria-live="polite"
        >
          {people && view !== "month" && view !== "year"
            ? spanTitle(days, todayKey, locale)
            : rangeTitle(view, days, locale)}
          {overlaps > 0 && view !== "month" && view !== "year" && (
            <span className="ml-2 text-role-meta text-state-warn-ink">
              ⚠ {t("calendar.v2.overlapCount", { count: String(overlaps) })}
            </span>
          )}
        </h2>
        <div className={people ? "ph-cal-tools" : "ml-auto flex flex-wrap items-center gap-2"}>
          <SegmentedControl
            segments={viewSegments}
            value={view}
            onChange={goView}
            ariaLabel={t("calendar.v2.viewLabel")}
          />
          {flags.schedulingPanel && (
            <Button
              variant={people ? "ghost" : "secondary"}
              onClick={() => setFinding((v) => !v)}
              aria-expanded={finding}
            >
              {t("calendar.v2.find.title")}
            </Button>
          )}
          {people && (
            <Button variant="ghost" onClick={() => setTools((v) => !v)} aria-expanded={tools}>
              {t("calendar.v2.calendars")}
            </Button>
          )}
          <Button
            variant={people ? "ghost" : "primary"}
            onClick={() => openNew()}
            className={people ? "ph-cal-new" : ""}
          >
            {t("calendar.newEvent")}
          </Button>
        </div>
      </header>

      {(!people || tools) && <NlBar ref={nlRef} onParsed={onParsed} />}

      {status && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-control border border-hairline bg-surface-canvas px-3 py-1.5 text-role-meta text-ink"
        >
          <span className="min-w-0 flex-1">{status.text}</span>
          {status.undoId && (
            <Button variant="link" onClick={() => void undoCreate(status.undoId as string)}>
              {t("calendar.v2.undo")}
            </Button>
          )}
        </div>
      )}
      {refetchingRange && (
        <p role="status" className="text-role-meta text-ink-2">
          {t("calendar.v2.updating")}
        </p>
      )}
      {eventsQuery.isError && (
        // The range read failed: say so and offer the retry, like every other
        // load error in the shell, instead of a dead red line.
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="min-w-0 text-role-meta text-state-danger-ink">{t("calendar.error.load")}</p>
          <Button variant="secondary" size="sm" onClick={() => void eventsQuery.refetch()}>
            {t("common.tryAgain")}
          </Button>
        </div>
      )}

      <div className={people ? "ph-cal-body" : "flex min-h-0 flex-1 gap-3"}>
        {showRail && (
          <nav
            aria-label={t("calendar.v2.rail")}
            className={people ? "ph-cal-rail" : "w-60 shrink-0 overflow-y-auto"}
          >
            <UpNext data={upNext.data} timeZone={timeZone} onOpen={setSelectedId} />
            <MiniMonth anchor={anchor} shown={days} todayKey={todayKey} onPick={openDay} />
            <CalendarsList
              accounts={accounts}
              hidden={hidden}
              onToggle={onToggleCalendar}
              loading={calendarsQuery.isLoading}
            />
          </nav>
        )}

        <div
          aria-busy={refetchingRange || undefined}
          className={`${people ? "ph-cal-view " : ""}min-h-0 min-w-0 flex-1 flex-col transition-opacity motion-reduce:transition-none ${
            findFills ? "hidden" : "flex"
          } ${refetchingRange ? "opacity-70" : ""}`}
        >
          {firstLoad ? (
            <p className="rounded-card border border-hairline bg-surface-panel px-4 py-5 text-center text-role-body text-ink-2">
              {t("calendar.gathering")}
            </p>
          ) : view === "year" ? (
            <YearView
              anchor={anchor}
              events={events}
              timeZone={timeZone}
              todayKey={todayKey}
              onOpenDay={openDay}
              onOpenMonth={openMonth}
            />
          ) : view === "month" ? (
            <MonthView {...commonView} describe={(e) => describe(e, null)} />
          ) : view === "agenda" ? (
            <AgendaView
              {...commonView}
              describe={(e) => describe(e, null)}
              due={people ? { deadlines, deadlineLabel } : undefined}
            />
          ) : (
            <TimeGrid
              days={days}
              events={events}
              timeZone={timeZone}
              todayKey={todayKey}
              now={now}
              selectedId={selectedId}
              colorOf={colorOf}
              describe={describe}
              timeLabel={timeLabel}
              onOpen={(e) => setSelectedId(e.id)}
              onOpenDay={openDay}
              contextMenu={
                askAbout
                  ? (e) => ({
                      label: t("actions.menu.event"),
                      sections: [
                        {
                          id: "event",
                          items: [
                            {
                              id: "open",
                              label: t("actions.open"),
                              shortcut: "Enter",
                              onSelect: () => setSelectedId(e.id),
                            },
                            {
                              id: "ask",
                              label: t("keys.askAbout"),
                              onSelect: () =>
                                askAbout(askContextForEvent({ id: e.id, title: e.title })),
                            },
                          ],
                        },
                      ],
                    })
                  : undefined
              }
              flat={people ? { deadlines, deadlineLabel } : undefined}
              onNudge={(e, d) => void onNudge(e, d)}
              onCreate={(dayKey, from, to) =>
                openNew(
                  draftForSpan(
                    zonedInstant(dayKey, from, timeZone),
                    zonedInstant(dayKey, to, timeZone),
                    timeZone,
                  ),
                )
              }
            />
          )}
        </div>

        {(finding || (selected && wide)) && (
          <div
            data-cal-scroll
            className={`flex flex-col gap-3 overflow-y-auto ${
              findFills ? "min-w-0 flex-1" : "w-[22.5rem] shrink-0"
            }`}
          >
            {finding && flags.schedulingPanel && (
              <FindATimePanel
                todayKey={todayKey}
                displayZone={timeZone}
                onDraft={onFindDraft}
                onClose={() => setFinding(false)}
              />
            )}
            {wide && peek}
          </div>
        )}
      </div>

      {/* Under 1200px the peek is a dialog over the view. */}
      {!wide && selected && (
        <Dialog
          open
          onClose={() => setSelectedId(null)}
          size="md"
          title={selected.title || t("common.untitled")}
        >
          {peek}
        </Dialog>
      )}

      <EventComposerDialog
        key={composerKey}
        open={composer !== null}
        initial={composer ?? emptyDraft(now, timeZone)}
        calendars={writable}
        events={eventsQuery.data ?? []}
        displayZone={timeZone}
        onCancel={() => setComposer(null)}
        onSaved={onSaved}
      />
    </div>
  );
}
