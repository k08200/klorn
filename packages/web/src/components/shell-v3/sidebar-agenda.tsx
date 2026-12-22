"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTodayEvents } from "../../app/today/use-today-data";
import { useT } from "../../lib/i18n";
import { durationParts, type SidebarAgendaRow, sidebarAgenda } from "../../lib/sidebar-v3";
import { useDisplayTimeZone } from "../../lib/use-time-zone";
import { formatTime } from "../calendar/month-utils";
import { Icon, Icons } from "../icons";
import { SIDEBAR_HEADER_ACTION, SIDEBAR_ROW_BASE, SidebarSection } from "./sidebar-section";

const CALENDAR_HREF = "/calendar";
/** The clock moves the rows along: a finished meeting drops off within a minute. */
const TICK_MS = 60_000;

function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * Today's agenda (sidebar v2; the Roster / Tempo pattern): the next meetings
 * still to come today, each with its start time, a bar in its calendar's
 * colour, its length and — only on a known meeting service — the service's
 * name and a Join link (lib/meeting-link.ts vouches for the URL). The header
 * names the date and opens Calendar. Reads Today's own calendar query, so on
 * Today the two share one request.
 */
export function SidebarAgenda() {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const now = useMinuteClock();
  const { events, loading, failed, retry } = useTodayEvents(now, timeZone, true);
  const agenda = sidebarAgenda(events, now);
  const dateLabel = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone,
  }).format(now);

  return (
    <SidebarSection
      id="sidebar-agenda"
      title={t("shellV3.sidebar.agenda.title")}
      meta={dateLabel}
      action={
        <Link
          href={CALENDAR_HREF}
          aria-label={t("shellV3.sidebar.agenda.openCalendar")}
          title={t("shellV3.sidebar.agenda.openCalendar")}
          className={SIDEBAR_HEADER_ACTION}
        >
          <Icon icon={Icons.calendar} size={16} />
        </Link>
      }
    >
      {loading ? (
        <div aria-hidden="true" className="space-y-2 px-3 py-1">
          <div className="h-8 animate-pulse rounded-control bg-hover motion-reduce:animate-none" />
          <div className="h-8 animate-pulse rounded-control bg-hover motion-reduce:animate-none" />
        </div>
      ) : failed ? (
        <div role="alert" className="flex items-center gap-2 px-3 py-1">
          <p className="flex-1 text-role-caption text-ink-3">{t("shellV3.sidebar.agenda.error")}</p>
          <button
            type="button"
            onClick={retry}
            className="focus-ring rounded-chip px-2 py-1 text-role-caption font-medium text-ink-2 hover:bg-hover pointer-coarse:min-h-11"
          >
            {t("shellV3.sidebar.retry")}
          </button>
        </div>
      ) : agenda.rows.length === 0 ? (
        <p className="px-3 py-1 text-role-meta text-ink-3">
          {agenda.timedToday > 0
            ? t("shellV3.sidebar.agenda.done")
            : t("shellV3.sidebar.agenda.none")}
        </p>
      ) : (
        <ul className="space-y-0.5">
          {agenda.rows.map((row) => (
            <AgendaRow key={row.id} row={row} timeZone={timeZone} />
          ))}
        </ul>
      )}
      {!loading && !failed && (agenda.more > 0 || agenda.allDay > 0) && (
        <Link
          href={CALENDAR_HREF}
          className="focus-ring mx-2 flex min-h-8 items-center gap-2 rounded-control px-3 text-role-caption text-ink-3 hover:bg-hover hover:text-ink pointer-coarse:min-h-11"
        >
          {[
            agenda.more > 0
              ? t("shellV3.sidebar.agenda.more", { count: String(agenda.more) })
              : null,
            agenda.allDay > 0
              ? t("shellV3.sidebar.agenda.allDay", { count: String(agenda.allDay) })
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Link>
      )}
    </SidebarSection>
  );
}

/** One meeting: start time, colour bar, title, length · service, and Join. */
function AgendaRow({ row, timeZone }: { row: SidebarAgendaRow; timeZone: string }) {
  const { t, locale } = useT();
  const title = row.title || t("common.untitled");
  const length = durationParts(row.minutes);
  const lengthText = !length
    ? null
    : length.kind === "minutes"
      ? t("shellV3.sidebar.agenda.minutes", { minutes: String(length.minutes) })
      : length.minutes === 0
        ? t("shellV3.sidebar.agenda.hours", { hours: String(length.hours) })
        : t("shellV3.sidebar.agenda.hoursMinutes", {
            hours: String(length.hours),
            minutes: String(length.minutes),
          });
  const detail = [lengthText, row.provider].filter(Boolean).join(" · ");
  return (
    <li className="flex items-center gap-1 pr-1">
      <Link
        href={CALENDAR_HREF}
        className={`${SIDEBAR_ROW_BASE} min-w-0 flex-1 items-start py-1.5`}
      >
        <span className="w-10 shrink-0 pt-px text-role-caption font-medium tabular-nums text-ink-2">
          {row.now ? (
            <span className="font-semibold text-accent-deep">
              {t("shellV3.sidebar.agenda.now")}
            </span>
          ) : (
            formatTime(row.start, timeZone, locale)
          )}
        </span>
        <span
          aria-hidden="true"
          className={`w-0.5 self-stretch rounded-full ${row.color ? "" : "bg-accent"}`}
          style={row.color ? { backgroundColor: row.color } : undefined}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-role-label text-ink">{title}</span>
          {detail && <span className="block truncate text-role-caption text-ink-3">{detail}</span>}
        </span>
      </Link>
      {row.joinable && row.joinHref && row.provider && (
        <a
          href={row.joinHref}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("shellV3.sidebar.agenda.joinLabel", { title, provider: row.provider })}
          className="focus-ring shrink-0 rounded-chip border border-hairline px-2 py-1 text-role-caption font-medium text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:min-h-11"
        >
          {t("shellV3.sidebar.agenda.join")}
        </a>
      )}
    </li>
  );
}
