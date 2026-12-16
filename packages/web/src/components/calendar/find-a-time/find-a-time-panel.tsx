"use client";

/**
 * FindATimePanel (calendar.md §6, SCHEDULING_PANEL) — people, a length, a date
 * range and working hours → the first slots free for everyone whose calendar
 * is visible, each read in every listed zone. People whose calendars Klorn
 * cannot see are NAMED as unknown, never counted as free. A slot becomes a
 * draft event (the composer — saving stays the user's) or is copied as text
 * ("Copy times"); this panel never writes to a calendar.
 */

import type { SuggestedSlotWire, SuggestSlotsResponse } from "@klorn/contract";
import { useId, useState } from "react";
import { useT } from "../../../lib/i18n";
import Button from "../../ui/button";
import { suggestSlots } from "../calendar-v2-api";
import { writeErrorKey } from "../composer/composer-model";
import { zoneAbbreviation } from "../zoned-time";
import {
  buildSuggestRequest,
  copyTimesText,
  defaultFindForm,
  FIND_DURATIONS,
  FIND_MAX_RANGE_DAYS,
  type FindATimeForm,
  slotLine,
} from "./find-a-time-model";

export interface FindATimePanelProps {
  todayKey: string;
  displayZone: string;
  /** Prefill (the mail sender, a chat request). */
  initialPeople?: string;
  onDraft: (slot: SuggestedSlotWire, emails: string[]) => void;
  /** "Insert in reply" when the host can (the mail reader); else only Copy times. */
  onInsertTimes?: (text: string) => void;
  onClose?: () => void;
}

export function FindATimePanel({
  todayKey,
  displayZone,
  initialPeople,
  onDraft,
  onInsertTimes,
  onClose,
}: FindATimePanelProps) {
  const { t, locale } = useT();
  const id = useId();
  const [form, setForm] = useState<FindATimeForm>(() => ({
    ...defaultFindForm(todayKey),
    peopleText: initialPeople ?? "",
  }));
  const [zoneText, setZoneText] = useState("");
  const [result, setResult] = useState<SuggestSlotsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const set = <K extends keyof FindATimeForm>(key: K, value: FindATimeForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const label = (zone: string, at: Date) => zoneAbbreviation(zone, at, locale);

  const search = async () => {
    const extraZones = zoneText
      .split(/[\s,]+/)
      .map((z) => z.trim())
      .filter(Boolean);
    const built = buildSuggestRequest({ ...form, extraZones }, displayZone);
    if ("error" in built) {
      setError(t(`calendar.v2.find.error.${built.error}`));
      return;
    }
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setResult(await suggestSlots(built.request));
    } catch (err) {
      setError(t(writeErrorKey(err)));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!result) return;
    const text = copyTimesText(result.slots, locale, label);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setError(t("calendar.v2.find.copyFailed"));
    }
  };

  const input =
    "focus-ring min-h-9 rounded-control border border-hairline-control bg-surface-panel px-2 text-role-body text-ink pointer-coarse:min-h-11";
  const lab = "text-role-caption font-medium text-ink-2";

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-card border border-hairline bg-surface-panel p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id={`${id}-title`} className="text-role-head text-ink">
          {t("calendar.v2.find.title")}
        </h2>
        {onClose && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t("calendar.v2.find.close")}
          >
            ×
          </Button>
        )}
      </div>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
        className="flex flex-col gap-2"
      >
        <label htmlFor={`${id}-people`} className={lab}>
          {t("calendar.v2.find.people")}
        </label>
        <input
          id={`${id}-people`}
          value={form.peopleText}
          onChange={(e) => set("peopleText", e.target.value)}
          placeholder={t("calendar.v2.find.peoplePlaceholder")}
          className={input}
        />
        <div className="flex flex-wrap gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-duration`} className={lab}>
              {t("calendar.v2.composer.duration")}
            </label>
            <select
              id={`${id}-duration`}
              value={form.durationMin}
              onChange={(e) => set("durationMin", Number(e.target.value))}
              className={input}
            >
              {FIND_DURATIONS.map((m) => (
                <option key={m} value={m}>
                  {t("calendar.v2.composer.minutes", { count: String(m) })}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-from`} className={lab}>
              {t("calendar.v2.find.from")}
            </label>
            <input
              id={`${id}-from`}
              type="date"
              value={form.fromDay}
              onChange={(e) => set("fromDay", e.target.value)}
              className={input}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-days`} className={lab}>
              {t("calendar.v2.find.days")}
            </label>
            <input
              id={`${id}-days`}
              type="number"
              min={1}
              max={FIND_MAX_RANGE_DAYS}
              value={form.days}
              onChange={(e) => set("days", Number(e.target.value))}
              className={`${input} w-20`}
            />
          </div>
          <fieldset className="flex flex-col gap-1">
            <legend className={lab}>{t("calendar.v2.find.hours")}</legend>
            <span className="flex items-center gap-1">
              <input
                type="time"
                aria-label={t("calendar.v2.find.hoursFrom")}
                value={form.workStart}
                onChange={(e) => set("workStart", e.target.value)}
                className={input}
              />
              <span aria-hidden="true">–</span>
              <input
                type="time"
                aria-label={t("calendar.v2.find.hoursTo")}
                value={form.workEnd}
                onChange={(e) => set("workEnd", e.target.value)}
                className={input}
              />
            </span>
          </fieldset>
        </div>
        <label htmlFor={`${id}-zones`} className={lab}>
          {t("calendar.v2.find.zones", { zone: displayZone })}
        </label>
        <input
          id={`${id}-zones`}
          value={zoneText}
          onChange={(e) => setZoneText(e.target.value)}
          placeholder={t("calendar.v2.find.zonesPlaceholder")}
          className={input}
        />
        <div>
          <Button type="submit" variant="primary" loading={busy}>
            {t("calendar.v2.find.search")}
          </Button>
        </div>
      </form>

      {error && (
        <p role="alert" className="text-role-meta text-state-danger-ink">
          {error}
        </p>
      )}

      {result && (
        <div aria-live="polite" className="flex flex-col gap-2">
          {result.unknownMembers.length > 0 && (
            <p className="rounded-control border border-state-warn-line bg-state-warn-bg px-2 py-1 text-role-meta text-state-warn-ink">
              {t("calendar.v2.find.unknown", { list: result.unknownMembers.join(", ") })}
            </p>
          )}
          {result.slots.length === 0 ? (
            <p className="text-role-body text-ink-2">{t("calendar.v2.find.none")}</p>
          ) : (
            <>
              <ul className="flex flex-col gap-1.5">
                {result.slots.map((slot) => (
                  <li
                    key={slot.start}
                    className="flex flex-wrap items-center gap-2 rounded-control border border-hairline px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      {slot.local.map((local, i) => (
                        <p
                          key={local.timeZone}
                          className={
                            i === 0 ? "text-role-body text-ink" : "text-role-meta text-ink-2"
                          }
                        >
                          {slotLine(local, locale, label(local.timeZone, new Date(slot.start)))}
                        </p>
                      ))}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        onDraft(slot, result.checkedMembers.concat(result.unknownMembers))
                      }
                    >
                      {t("calendar.v2.find.draft")}
                    </Button>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => void copy()}>
                  {copied ? t("calendar.v2.find.copied") : t("calendar.v2.find.copy")}
                </Button>
                {onInsertTimes && (
                  <Button
                    variant="secondary"
                    onClick={() => onInsertTimes(copyTimesText(result.slots, locale, label))}
                  >
                    {t("calendar.v2.find.insert")}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
