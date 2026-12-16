"use client";

/**
 * EventComposer (calendar.md §6.1, CALENDAR_V2) — the one confirm card for every
 * create / edit path: Title, When (date · start · length), Time zone, Calendar
 * (Save to), Guests with an explicit "Send invitations" (OFF by default),
 * Location, the overlaps line, and the quote of the mail it came from.
 *
 * Saving is always the user's click. With invitations on, the button reads
 * "Save and send invites" and the API records a `send_invites` ActionReceipt
 * (payload hash) before it asks the provider to email anyone — the
 * deterministic floor. Two presentations: `inline` (a card inside a panel, e.g.
 * the mail reader's Schedule panel) and `dialog` (New event, the grid).
 */

import { useId, useMemo, useRef, useState } from "react";
import { useT } from "../../../lib/i18n";
import Button from "../../ui/button";
import Checkbox from "../../ui/checkbox";
import Dialog from "../../ui/dialog";
import {
  type CalendarEventV2,
  createEvent,
  type SavedEvent,
  updateEvent,
} from "../calendar-v2-api";
import { type RailCalendar, refKey } from "../calendars-model";
import { formatTime } from "../month-utils";
import { noonOfKey, zoneAbbreviation } from "../zoned-time";
import {
  buildWriteBody,
  type ComposerDraft,
  DURATION_CHOICES,
  draftConflicts,
  draftSpan,
  GUESTS_MAX,
  parseGuests,
  saveLabelKey,
  startInZone,
  validateDraft,
  willSendInvites,
  writeErrorKey,
} from "./composer-model";

export interface EventComposerProps {
  initial: ComposerDraft;
  /** Calendars the user can save to, each with its account's label. */
  calendars: ReadonlyArray<RailCalendar & { accountLabel: string }>;
  /** Loaded events, for the overlaps line. */
  events: readonly CalendarEventV2[];
  /** The display zone (offered first, and read for the other-zone line). */
  displayZone: string;
  /** Shown above the form: "from mail: …". */
  sourceLabel?: string | null;
  onSaved: (event: SavedEvent, draft: ComposerDraft) => void;
  onCancel: () => void;
}

/** Zones offered: the display zone and the draft's first, then every zone the engine knows. */
function zoneOptions(first: readonly string[]): string[] {
  const all =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([...first.filter(Boolean), ...all])];
}

export function EventComposerForm({
  initial,
  calendars,
  events,
  displayZone,
  sourceLabel,
  onSaved,
  onCancel,
}: EventComposerProps) {
  const { t, locale } = useT();
  const id = useId();
  const [draft, setDraft] = useState<ComposerDraft>(initial);
  const [guestText, setGuestText] = useState("");
  const [badGuests, setBadGuests] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const set = <K extends keyof ComposerDraft>(key: K, value: ComposerDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const zones = useMemo(
    () => zoneOptions([displayZone, initial.timeZone]),
    [displayZone, initial.timeZone],
  );
  const conflicts = draftConflicts(draft, events);
  const other = startInZone(draft, draft.timeZone === displayZone ? "" : displayZone);
  const invites = willSendInvites(draft);
  const selectedRef = draft.calendarRef ? refKey(draft.calendarRef) : "";

  const commitGuests = (text: string) => {
    const { valid, invalid } = parseGuests(text);
    setBadGuests(invalid);
    if (valid.length > 0) {
      setDraft((d) => ({
        ...d,
        guests: [...new Set([...d.guests, ...valid])].slice(0, GUESTS_MAX),
      }));
    }
    setGuestText(invalid.join(" "));
  };

  const save = async () => {
    // Pick up an address typed but not yet committed.
    let current = draft;
    if (guestText.trim()) {
      const { valid, invalid } = parseGuests(guestText);
      if (invalid.length > 0) {
        setBadGuests(invalid);
        setError(t("calendar.v2.composer.error.guests"));
        return;
      }
      current = { ...draft, guests: [...new Set([...draft.guests, ...valid])] };
      setDraft(current);
      setGuestText("");
    }
    const invalid = validateDraft(current);
    if (invalid) {
      setError(t(`calendar.v2.composer.error.${invalid}`));
      if (invalid === "title") titleRef.current?.focus();
      return;
    }
    const body = buildWriteBody(current, current.eventId ? initial : undefined);
    if (!body) return;
    setSaving(true);
    setError(null);
    try {
      const saved = current.eventId
        ? await updateEvent(current.eventId, body)
        : await createEvent(body);
      onSaved(saved, current);
    } catch (err) {
      setError(t(writeErrorKey(err)));
    } finally {
      setSaving(false);
    }
  };

  const field = "flex flex-col gap-1";
  const label = "text-role-caption font-medium text-ink-2";
  const input =
    "focus-ring min-h-9 rounded-control border border-hairline-control bg-surface-panel px-2 text-role-body text-ink pointer-coarse:min-h-11";
  const span = draftSpan(draft);

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      className="flex flex-col gap-3"
    >
      {(sourceLabel || draft.quote) && (
        <div className="rounded-control border border-hairline bg-surface-canvas px-3 py-2">
          {sourceLabel && <p className="text-role-caption text-ink-3">{sourceLabel}</p>}
          {draft.quote && (
            <blockquote className="mt-0.5 line-clamp-2 text-role-meta text-ink-2">
              “{draft.quote}”
            </blockquote>
          )}
        </div>
      )}

      <div className={field}>
        <label htmlFor={`${id}-title`} className={label}>
          {t("calendar.v2.composer.title")}
        </label>
        <input
          id={`${id}-title`}
          ref={titleRef}
          value={draft.title}
          onChange={(e) => set("title", e.target.value)}
          maxLength={200}
          required
          className={input}
        />
      </div>

      <fieldset className="flex flex-wrap items-end gap-2">
        <legend className={`${label} mb-1`}>{t("calendar.v2.composer.when")}</legend>
        <div className={field}>
          <label htmlFor={`${id}-date`} className="sr-only">
            {t("calendar.v2.composer.date")}
          </label>
          <input
            id={`${id}-date`}
            type="date"
            value={draft.date}
            onChange={(e) => set("date", e.target.value)}
            className={input}
          />
        </div>
        {!draft.allDay && (
          <>
            <div className={field}>
              <label htmlFor={`${id}-start`} className="sr-only">
                {t("calendar.v2.composer.start")}
              </label>
              <input
                id={`${id}-start`}
                type="time"
                step={300}
                value={draft.start}
                onChange={(e) => set("start", e.target.value)}
                className={input}
              />
            </div>
            <div className={field}>
              <label htmlFor={`${id}-duration`} className="sr-only">
                {t("calendar.v2.composer.duration")}
              </label>
              <select
                id={`${id}-duration`}
                value={draft.durationMin}
                onChange={(e) => set("durationMin", Number(e.target.value))}
                className={input}
              >
                {[...new Set([...DURATION_CHOICES, draft.durationMin])]
                  .sort((a, b) => a - b)
                  .map((m) => (
                    <option key={m} value={m}>
                      {t("calendar.v2.composer.minutes", { count: String(m) })}
                    </option>
                  ))}
              </select>
            </div>
          </>
        )}
        <div className={field}>
          <label htmlFor={`${id}-zone`} className="sr-only">
            {t("calendar.v2.composer.timeZone")}
          </label>
          <select
            id={`${id}-zone`}
            value={draft.timeZone}
            onChange={(e) => set("timeZone", e.target.value)}
            className={`${input} max-w-48`}
          >
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </div>
        <Checkbox
          checked={draft.allDay}
          onCheckedChange={(v) => set("allDay", v)}
          label={t("calendar.v2.allDay")}
        />
      </fieldset>
      {other && span && (
        <p className="-mt-1 text-role-meta text-ink-2">
          {t("calendar.v2.composer.inOtherZone", {
            day: new Intl.DateTimeFormat(locale, {
              weekday: "short",
              month: "short",
              day: "numeric",
              timeZone: "UTC",
            }).format(noonOfKey(other.date)),
            time: other.time,
            zone: zoneAbbreviation(displayZone, span.start, locale),
          })}
        </p>
      )}

      <div className={field}>
        <label htmlFor={`${id}-calendar`} className={label}>
          {t("calendar.v2.composer.calendar")}
        </label>
        <select
          id={`${id}-calendar`}
          value={selectedRef}
          onChange={(e) => {
            const picked = calendars.find((c) => c.key === e.target.value);
            set("calendarRef", picked?.ref ?? null);
          }}
          className={input}
        >
          <option value="">
            {draft.sourceEmailId
              ? t("calendar.v2.composer.calendarFromMail")
              : t("calendar.v2.composer.calendarDefault")}
          </option>
          {calendars.map((c) => (
            <option key={c.key} value={c.key}>
              {c.accountLabel === c.name ? c.name : `${c.name} — ${c.accountLabel}`}
            </option>
          ))}
        </select>
      </div>

      <div className={field}>
        <label htmlFor={`${id}-guests`} className={label}>
          {t("calendar.v2.composer.guests")}
        </label>
        {draft.guests.length > 0 && (
          <ul className="flex flex-wrap gap-1" aria-label={t("calendar.v2.composer.guestList")}>
            {draft.guests.map((g) => (
              <li
                key={g}
                className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface-canvas pl-2 text-role-caption text-ink"
              >
                {g}
                <button
                  type="button"
                  onClick={() =>
                    set(
                      "guests",
                      draft.guests.filter((x) => x !== g),
                    )
                  }
                  aria-label={t("calendar.v2.composer.removeGuest", { email: g })}
                  className="focus-ring inline-flex size-6 items-center justify-center rounded-full text-ink-2 hover:bg-hover pointer-coarse:size-11"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          id={`${id}-guests`}
          type="email"
          multiple
          value={guestText}
          placeholder={t("calendar.v2.composer.guestsPlaceholder")}
          aria-invalid={badGuests.length > 0}
          aria-describedby={badGuests.length > 0 ? `${id}-guests-error` : undefined}
          onChange={(e) => {
            const value = e.target.value;
            if (/[,;\s]$/.test(value)) commitGuests(value);
            else setGuestText(value);
          }}
          onBlur={() => guestText.trim() && commitGuests(guestText)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && guestText.trim()) {
              e.preventDefault();
              commitGuests(guestText);
            }
          }}
          className={input}
        />
        {badGuests.length > 0 && (
          <p id={`${id}-guests-error`} className="text-role-meta text-state-danger-ink">
            {t("calendar.v2.composer.badGuests", { list: badGuests.join(", ") })}
          </p>
        )}
        {draft.guests.length > 0 && (
          <Checkbox
            checked={draft.sendInvites}
            onCheckedChange={(v) => set("sendInvites", v)}
            label={t("calendar.v2.composer.sendInvites")}
            description={
              draft.sendInvites
                ? t("calendar.v2.composer.sendInvitesOn", { count: String(draft.guests.length) })
                : t("calendar.v2.composer.sendInvitesOff")
            }
          />
        )}
      </div>

      <div className={field}>
        <label htmlFor={`${id}-location`} className={label}>
          {t("calendar.v2.composer.location")}
        </label>
        <input
          id={`${id}-location`}
          value={draft.location}
          onChange={(e) => set("location", e.target.value)}
          maxLength={500}
          className={input}
        />
      </div>

      {conflicts.length > 0 && (
        <p className="rounded-control border border-state-warn-line bg-state-warn-bg px-2 py-1 text-role-meta text-state-warn-ink">
          ⚠{" "}
          {t("calendar.v2.composer.overlaps", {
            list: conflicts
              .slice(0, 3)
              .map(
                (c) =>
                  `“${c.title || t("common.untitled")}” ${formatTime(new Date(c.startTime), displayZone, locale)}–${formatTime(new Date(c.endTime), displayZone, locale)}`,
              )
              .join(", "),
          })}
        </p>
      )}

      {error && (
        <p role="alert" className="text-role-meta text-state-danger-ink">
          {error}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onCancel} disabled={saving}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          {t(saveLabelKey(draft))}
        </Button>
      </div>
      {invites && (
        <p className="text-right text-role-caption text-ink-3">
          {t("calendar.v2.composer.receiptNote")}
        </p>
      )}
    </form>
  );
}

/** The composer as a dialog (New event, the grid, Find a time). */
export function EventComposerDialog({ open, ...props }: EventComposerProps & { open: boolean }) {
  const { t } = useT();
  return (
    <Dialog
      open={open}
      onClose={props.onCancel}
      size="md"
      title={
        props.initial.eventId
          ? t("calendar.v2.composer.editTitle")
          : t("calendar.v2.composer.newTitle")
      }
    >
      {open && <EventComposerForm {...props} />}
    </Dialog>
  );
}
