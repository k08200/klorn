"use client";

/**
 * CalendarRail (calendar.md §4, §5.1) — the left rail of Calendar v2:
 *  - Up next: the next one or two timed events, a countdown, Join on a known
 *    meeting host (GET /api/calendar/next; the server vouched for the link and
 *    the client checks it again, lib/meeting-link.ts).
 *  - a mini month (the shown range highlighted; a day opens that day),
 *  - Calendars, grouped by ACCOUNT (titled by its address), each with its
 *    colour bar and a checkbox that shows or hides it on this device; a
 *    read-only linked account says so. "Manage…" goes to Settings › Accounts —
 *    connecting and disconnecting no longer live on the calendar page (A5).
 */

import type { NextEventResponse } from "@klorn/contract";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useT } from "../../lib/i18n";
import { safeMeetingHref } from "../../lib/meeting-link";
import Checkbox from "../ui/checkbox";
import type { RailAccount } from "./calendars-model";
import { formatTime } from "./month-utils";
import { clockSkewMs, upNextWhen } from "./up-next-model";
import { visibleDays } from "./view-model";
import { noonOfKey } from "./zoned-time";

/** "Mon, Dec 28", in the reader's language. */
function formatDay(date: Date, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(date);
}

export function UpNext({
  data,
  timeZone,
  onOpen,
}: {
  data: NextEventResponse | undefined;
  timeZone: string;
  onOpen: (eventId: string) => void;
}) {
  const { t, locale } = useT();
  const [deviceNow, setDeviceNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setDeviceNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  // Keep the server's clock: skew measured when the data arrived.
  const [skew, setSkew] = useState(0);
  useEffect(() => {
    if (data?.now) setSkew(clockSkewMs(data.now, Date.now()));
  }, [data?.now]);
  const now = new Date(deviceNow + skew);
  const events = data?.events ?? [];

  return (
    <section aria-labelledby="calendar-up-next" className="mb-4">
      <h2 id="calendar-up-next" className="mb-1 px-1 text-role-caption font-medium text-ink-3">
        {t("calendar.v2.upNext")}
      </h2>
      {events.length === 0 ? (
        <p className="px-1 text-role-meta text-ink-2">{t("calendar.v2.upNextNone")}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {events.map((event) => {
            const when = upNextWhen(event, now, timeZone);
            const start = new Date(event.startTime);
            const whenText =
              when.kind === "now"
                ? t("calendar.v2.upNextNow")
                : when.kind === "minutes"
                  ? t("calendar.v2.upNextIn", { count: String(when.minutes) })
                  : when.kind === "day"
                    ? `${formatDay(start, timeZone, locale)} · ${formatTime(start, timeZone, locale)}`
                    : formatTime(start, timeZone, locale);
            const href = safeMeetingHref(event.joinUrl);
            return (
              <li key={event.id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onOpen(event.id)}
                  className="focus-ring flex min-h-hit-sm min-w-0 flex-1 flex-col rounded-control px-1 py-0.5 text-left hover:bg-hover"
                >
                  <span className="truncate text-role-label text-ink">
                    {event.title || t("common.untitled")}
                  </span>
                  <span className="text-role-caption text-ink-2">{whenText}</span>
                </button>
                {href && (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("calendar.v2.joinNamed", {
                      title: event.title || t("common.untitled"),
                    })}
                    className="focus-ring inline-flex min-h-hit-sm items-center rounded-control bg-accent-solid px-2.5 text-role-label text-accent-solid-ink hover:bg-accent-solid-hover"
                  >
                    {t("calendar.v2.join")}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function MiniMonth({
  anchor,
  shown,
  todayKey,
  onPick,
}: {
  anchor: string;
  shown: readonly string[];
  todayKey: string;
  onPick: (dayKey: string) => void;
}) {
  const { t, locale } = useT();
  const [month, setMonth] = useState(anchor.slice(0, 7));
  useEffect(() => setMonth(anchor.slice(0, 7)), [anchor]);
  const days = visibleDays("month", `${month}-01`);
  const title = new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(noonOfKey(`${month}-15`));
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" });
  const dayLong = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: "UTC" });
  const shift = (delta: number) => {
    const d = new Date(`${month}-15T12:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + delta);
    setMonth(d.toISOString().slice(0, 7));
  };
  const shownSet = new Set(shown);

  return (
    <section aria-label={t("calendar.v2.miniMonth")} className="mb-4">
      <div className="mb-1 flex items-center justify-between px-1">
        <span className="text-role-label text-ink">{title}</span>
        <span className="flex">
          <button
            type="button"
            onClick={() => shift(-1)}
            aria-label={t("calendar.prevMonth")}
            className="focus-ring inline-flex size-8 items-center justify-center rounded-control text-ink-2 hover:bg-hover pointer-coarse:size-11"
          >
            ‹
          </button>
          <button
            type="button"
            onClick={() => shift(1)}
            aria-label={t("calendar.nextMonth")}
            className="focus-ring inline-flex size-8 items-center justify-center rounded-control text-ink-2 hover:bg-hover pointer-coarse:size-11"
          >
            ›
          </button>
        </span>
      </div>
      <div className="grid grid-cols-7 text-center">
        {days.slice(0, 7).map((d) => (
          <span key={d} aria-hidden="true" className="text-role-caption text-ink-3">
            {weekday.format(noonOfKey(d))}
          </span>
        ))}
        {days.map((d) => {
          const inMonth = d.startsWith(month);
          const isToday = d === todayKey;
          return (
            <button
              key={d}
              type="button"
              onClick={() => onPick(d)}
              aria-label={dayLong.format(noonOfKey(d))}
              aria-current={isToday ? "date" : undefined}
              className={`focus-ring mx-auto inline-flex size-7 items-center justify-center rounded-full text-role-caption tabular-nums pointer-coarse:size-11 ${
                isToday
                  ? "bg-accent-solid text-accent-solid-ink"
                  : shownSet.has(d)
                    ? "bg-selected text-ink"
                    : inMonth
                      ? "text-ink hover:bg-hover"
                      : "text-ink-3 hover:bg-hover"
              }`}
            >
              {Number(d.slice(8, 10))}
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function CalendarsList({
  accounts,
  hidden,
  onToggle,
  loading,
}: {
  accounts: readonly RailAccount[];
  hidden: ReadonlySet<string>;
  onToggle: (key: string) => void;
  loading: boolean;
}) {
  const { t } = useT();
  return (
    <section aria-labelledby="calendar-rail-calendars" className="mb-4">
      <h2
        id="calendar-rail-calendars"
        className="mb-1 px-1 text-role-caption font-medium text-ink-3"
      >
        {t("calendar.v2.calendars")}
      </h2>
      {loading && accounts.length === 0 ? (
        <p className="px-1 text-role-meta text-ink-2">{t("calendar.v2.loadingCalendars")}</p>
      ) : (
        accounts.map((account) => (
          <div key={account.account} className="mb-2">
            <p className="truncate px-1 text-role-caption text-ink-2" title={account.label}>
              {account.label}
              {account.readOnlyReason === "read_only" && ` · ${t("calendar.v2.readOnly")}`}
              {account.readOnlyReason === "unavailable" && ` · ${t("calendar.v2.unavailable")}`}
              {account.readOnlyReason === "not_connected" && ` · ${t("calendar.v2.notConnected")}`}
            </p>
            <ul>
              {account.calendars.map((calendar) => (
                <li key={calendar.key} className="flex min-w-0 items-center gap-1.5 px-1">
                  <span
                    aria-hidden="true"
                    className="h-4 w-[3px] shrink-0 rounded-full"
                    style={{ backgroundColor: calendar.color ?? "var(--color-accent)" }}
                  />
                  <Checkbox
                    checked={!hidden.has(calendar.key)}
                    onCheckedChange={() => onToggle(calendar.key)}
                    label={calendar.name}
                    className="min-w-0 truncate"
                  />
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
      <Link
        href="/settings/accounts"
        className="focus-ring inline-flex min-h-hit-sm items-center rounded-control px-1 text-role-label text-ink-2 hover:bg-hover hover:text-ink"
      >
        {t("calendar.v2.manage")}
      </Link>
    </section>
  );
}
