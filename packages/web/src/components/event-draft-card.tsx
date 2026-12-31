"use client";

// Confirm card for a calendar event. Nothing writes to the calendar until the
// user taps Save HERE: the chat engine only drafts (EventDraftCard, saved
// through the same Pro-gated POST /api/calendar the New event dialog uses), and
// the smart action "Add to calendar" only proposes (components/smart-actions/
// smart-event-card.tsx, which renders its editable fields inside this frame).

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { type ReactNode, useId, useState } from "react";
import { API_BASE, authHeaders } from "../lib/api";
import { useT } from "../lib/i18n";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import { trackWrite } from "../lib/writes-in-flight";
import EventChangeCard, { type EventChangeDraft } from "./event-change-card";
import Button from "./ui/button";

/** A new event the assistant drafted (create_event). */
export interface EventCreateDraft {
  title: string;
  /** Timed: ISO 8601 with an offset. All-day: YYYY-MM-DD. */
  startTime: string;
  /** Timed: ISO 8601 with an offset. All-day: the EXCLUSIVE end date. */
  endTime: string;
  location?: string;
  /** Invitees (team mode P2) — saving is what sends the invitations. */
  attendees?: string[];
  allDay?: boolean;
  /** One popup reminder this many minutes before the start. */
  reminderMinutes?: number;
  description?: string;
  /** The user's zone the assistant resolved the times in. */
  timeZone?: string;
  /** The server's id for this draft: a second Save returns the first event. */
  draftId?: string;
  /** Set once saved, so a reloaded card still reads "Saved". */
  savedEventId?: string;
  savedAt?: string;
}

/**
 * The calendar card a chat message carries (`metadata.eventDraft`): a new
 * event, or an edit / delete of an existing one (`kind`, S6).
 */
export type EventDraft = EventCreateDraft | EventChangeDraft;

function isChangeDraft(draft: EventDraft): draft is EventChangeDraft {
  const kind = (draft as { kind?: unknown }).kind;
  return kind === "update" || kind === "delete";
}

type Translate = (key: string, vars?: Record<string, string>) => string;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` shifted by whole days. */
function shiftDateKey(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The calendar date of an all-day value: its UTC date (D1), a date-only string as is. */
function allDayKey(value: string): string | null {
  if (DATE_ONLY.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function dateKeyInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * The card's when-line. Timed events render in the display zone (D4): one day
 * → "Jun 1 (Tue) · 09:00–10:00", across days → both dates. All-day events
 * render by their date, never shifted by a zone: "Jun 1 (Tue) · All day", or
 * "Jun 1 (Tue) – Jun 3 (Thu) · All day" (the stored end date is exclusive).
 * A date outside the current year carries its year ("Tue, Jun 1, 2027"), so a
 * card for next year never reads as this year.
 */
export function formatDraftRange(
  draft: Pick<EventCreateDraft, "startTime" | "endTime" | "allDay">,
  timeZone: string,
  allDayLabel: string,
  locale?: string,
  now: Date = new Date(),
): string {
  const thisYear = dateKeyInZone(now, timeZone).slice(0, 4);
  const dayFormat = (zone: string, key: string) =>
    new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      weekday: "short",
      ...(key.slice(0, 4) === thisYear ? {} : { year: "numeric" as const }),
      timeZone: zone,
    });

  if (draft.allDay) {
    const startKey = allDayKey(draft.startTime);
    const endKey = allDayKey(draft.endTime);
    if (!startKey) return `${draft.startTime} · ${allDayLabel}`;
    const lastKey = endKey ? shiftDateKey(endKey, -1) : startKey;
    const format = dayFormat("UTC", startKey < lastKey ? lastKey : startKey);
    const first = format.format(new Date(`${startKey}T00:00:00Z`));
    if (lastKey <= startKey) return `${first} · ${allDayLabel}`;
    return `${first} – ${format.format(new Date(`${lastKey}T00:00:00Z`))} · ${allDayLabel}`;
  }

  const start = new Date(draft.startTime);
  const end = new Date(draft.endTime);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return `${draft.startTime} – ${draft.endTime}`;
  }
  const day = dayFormat(timeZone, dateKeyInZone(end, timeZone));
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  });
  if (dateKeyInZone(start, timeZone) === dateKeyInZone(end, timeZone)) {
    return `${day.format(start)} · ${time.format(start)}–${time.format(end)}`;
  }
  return `${day.format(start)} ${time.format(start)} – ${day.format(end)} ${time.format(end)}`;
}

function hhmm(minuteOfDay: number): string {
  const h = Math.floor(minuteOfDay / 60);
  const m = minuteOfDay % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * The reminder line. A timed event counts back from its start ("30 min
 * before"); an all-day one from 00:00 of its day, as Google does ("the day
 * before at 09:00" for 900 minutes).
 */
export function formatDraftReminder(minutes: number, allDay: boolean, t: Translate): string {
  let when: string;
  if (allDay) {
    const days = Math.ceil(minutes / 1440);
    const time = hhmm(days * 1440 - minutes);
    if (days === 0) when = t("chat.eventDraft.sameDayAt", { time });
    else if (days === 1) when = t("chat.eventDraft.dayBeforeAt", { time });
    else when = t("chat.eventDraft.daysBeforeAt", { n: String(days), time });
  } else if (minutes === 0) {
    when = t("chat.eventDraft.atStart");
  } else if (minutes % 1440 === 0) {
    when =
      minutes === 1440
        ? t("chat.eventDraft.dayBefore")
        : t("chat.eventDraft.daysBefore", { n: String(minutes / 1440) });
  } else if (minutes % 60 === 0) {
    when = t("chat.eventDraft.hoursBefore", { n: String(minutes / 60) });
  } else {
    when = t("chat.eventDraft.minutesBefore", { n: String(minutes) });
  }
  return t("chat.eventDraft.reminder", { when });
}

/** What a Save did: written, refused for the plan, or back to the card (e.g. a duplicate to confirm). */
export type EventSaveOutcome = "saved" | "paywalled" | "retry";

type SaveState = "idle" | "saving" | "saved" | "paywalled" | "error";

interface EventConfirmFrameProps {
  children: ReactNode;
  save: () => Promise<EventSaveOutcome>;
  /** False keeps Save disabled (a question on the card is still open). */
  canSave?: boolean;
  /** Replaces "Save to calendar" (e.g. "Add anyway" after a duplicate). */
  saveLabel?: string;
  /** Shown under "Saved" (e.g. a reminder that could not be set). */
  savedNote?: string | null;
  /** Replaces the content once saved (a card whose content is editable fields). */
  savedSummary?: ReactNode;
  /** Why Save is disabled, read with the button. */
  saveHint?: string | null;
  /** Already saved (a chat card whose stored draft carries savedEventId). */
  initiallySaved?: boolean;
}

/** The confirm card's frame: badge, content, and the Save → saved / paywall / error states. */
export function EventConfirmFrame({
  children,
  save,
  canSave = true,
  saveLabel,
  savedNote,
  savedSummary,
  saveHint,
  initiallySaved = false,
}: EventConfirmFrameProps) {
  const { t } = useT();
  const hintId = useId();
  const [state, setState] = useState<SaveState>(initiallySaved ? "saved" : "idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const run = async () => {
    setState("saving");
    setErrorMessage(null);
    try {
      const outcome = await save();
      setState(outcome === "retry" ? "idle" : outcome);
    } catch (err) {
      console.error("[EVENT] event save failed:", err);
      captureClientError(err);
      setErrorMessage(t("draft.error"));
      setState("error");
    }
  };

  return (
    <div className="mt-2 rounded-card border border-hairline bg-surface-panel p-3 text-role-body shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <span className="inline-flex rounded-chip bg-accent/10 px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-accent-deep ring-1 ring-inset ring-accent/20">
        {t("draft.title")}
      </span>
      {state === "saved" && savedSummary !== undefined ? savedSummary : children}

      {state === "saved" ? (
        <div className="mt-2" role="status">
          <p className="text-state-ok-ink">{t("draft.saved")}</p>
          {savedNote && <p className="mt-0.5 text-role-caption text-ink-2">{savedNote}</p>}
        </div>
      ) : state === "paywalled" ? (
        <p className="mt-2 text-ink-2">
          {t("draft.paywall")}{" "}
          <Link href="/billing" className="focus-ring text-accent-deep underline">
            {t("draft.seePlans")}
          </Link>
        </p>
      ) : (
        <div className="mt-2 flex items-center gap-3">
          <Button
            variant="primary"
            size="lg"
            onClick={() => void run()}
            loading={state === "saving"}
            disabled={!canSave}
            aria-describedby={!canSave && saveHint ? hintId : undefined}
          >
            {state === "saving" ? t("draft.saving") : (saveLabel ?? t("draft.save"))}
          </Button>
          {!canSave && saveHint && (
            <p id={hintId} className="text-role-caption text-ink-2">
              {saveHint}
            </p>
          )}
          {state === "error" && errorMessage && (
            <p className="text-state-danger-ink" role="alert">
              {errorMessage}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * POST /api/calendar for a create card: what the card carries, and no
 * CALENDAR_V2 field (calendarRef / timeZone / sendInvites) — one would reroute
 * the save to the v2 composer path, which does not save a card once.
 */
export function createSaveBody(draft: EventCreateDraft): Record<string, unknown> {
  return {
    title: draft.title,
    startTime: draft.startTime,
    endTime: draft.endTime,
    ...(draft.allDay === true ? { allDay: true } : {}),
    ...(draft.reminderMinutes !== undefined ? { reminderMinutes: draft.reminderMinutes } : {}),
    ...(draft.description ? { description: draft.description } : {}),
    ...(draft.location ? { location: draft.location } : {}),
    ...(draft.attendees?.length ? { attendees: draft.attendees } : {}),
    ...(draft.draftId ? { draftId: draft.draftId } : {}),
  };
}

/**
 * The zone a timed card was meant in, when this device shows another one (the
 * assistant resolved the times in the account's zone); null otherwise. An
 * all-day card is a date in every zone, so it never names one.
 */
export function draftZoneLine(draft: EventCreateDraft, displayZone: string): string | null {
  if (draft.allDay === true) return null;
  return draft.timeZone && draft.timeZone !== displayZone ? draft.timeZone : null;
}

/** A stored card the API marked saved (`savedEventId`) reads Saved after a reload. */
export function isSavedCard(draft: EventCreateDraft): boolean {
  return typeof draft.savedEventId === "string";
}

export default function EventDraftCard({ draft }: { draft: EventDraft }) {
  if (isChangeDraft(draft)) return <EventChangeCard draft={draft} />;
  return <EventCreateCard draft={draft} />;
}

function EventCreateCard({ draft }: { draft: EventCreateDraft }) {
  const queryClient = useQueryClient();
  const { t, locale } = useT();
  const displayZone = useDisplayTimeZone();
  const allDay = draft.allDay === true;
  const allDayLabel = t("chat.eventDraft.allDay");
  const draftZone = draftZoneLine(draft, displayZone);

  const save = async (): Promise<EventSaveOutcome> => {
    const res = await trackWrite(
      fetch(`${API_BASE}/api/calendar`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(createSaveBody(draft)),
      }),
    );

    if (res.status === 402 || res.status === 403) return "paywalled";
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`API ${res.status}: ${body.slice(0, 200)}`);
    }
    // A duplicate (this draft was already saved) is still "saved": the event exists once.
    void queryClient.invalidateQueries({ queryKey: queryKeys.calendar.all });
    return "saved";
  };

  return (
    <EventConfirmFrame save={save} initiallySaved={isSavedCard(draft)}>
      <p className="mt-1.5 font-medium text-ink">{draft.title}</p>
      <p className="mt-0.5 text-ink-2">
        {formatDraftRange(draft, displayZone, allDayLabel, locale)}
      </p>
      {draftZone && (
        <p className="mt-0.5 text-role-caption text-ink-2">
          {t("chat.eventDraft.inZone", {
            range: formatDraftRange(draft, draftZone, allDayLabel, locale),
            zone: draftZone,
          })}
        </p>
      )}
      {draft.reminderMinutes !== undefined && (
        <p className="mt-0.5 text-ink-2">{formatDraftReminder(draft.reminderMinutes, allDay, t)}</p>
      )}
      {draft.location && <p className="mt-0.5 text-ink-2">{draft.location}</p>}
      {draft.description && (
        <p className="mt-0.5 whitespace-pre-line text-role-caption text-ink-2">
          {draft.description}
        </p>
      )}
      {draft.attendees && draft.attendees.length > 0 && (
        <p className="mt-0.5 text-ink-2">{draft.attendees.join(", ")}</p>
      )}
    </EventConfirmFrame>
  );
}
