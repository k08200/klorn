"use client";

import Link from "next/link";
import { useRef } from "react";
import { MAIL_HREF, preselectMailLane } from "../../app/today/mail-link";
import { eventPhase, orderEvents } from "../../app/today/model";
import { FULL_BRIEF_HREF } from "../../app/today/needs-you-model";
import { useLaneMail, useTodayEvents } from "../../app/today/use-today-data";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { safeMeetingHref } from "../../lib/meeting-link";
import { ACCOUNTS_SETTINGS_HREF } from "../../lib/shell-v3";
import { AskSide } from "./ask-side";
import { LetterRows } from "./letter";
import { type PeopleState, useOpenedFocus } from "./people-context";

const QUEUE_ROWS = 5;

/** Nobody waits, or the list is not here yet: say which, and what comes next. */
export function QuietSheet({ people }: { people: PeopleState }) {
  const { t, locale } = useT();
  const { initSync } = useAuth();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useOpenedFocus(headingRef);
  const { clock, loading, failed, incomplete, others } = people;
  const calendar = useTodayEvents(clock.now, clock.timeZone, true);
  const queue = useLaneMail("QUEUE", true);
  const time = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: clock.timeZone,
    }).format(new Date(value));
  const ahead = orderEvents(calendar.events).filter((event) => {
    const phase = eventPhase(event, clock.now);
    return phase === "now" || phase === "upcoming";
  });
  const [next, ...rest] = ahead;
  const join = safeMeetingHref(next?.meetingLink);
  // First run: a zero is not true while mail is still being sorted.
  const sorting = initSync.status === "syncing" && !failed;
  const unsure = failed || incomplete;
  const title = loading
    ? "peopleHome.quiet.loading"
    : unsure
      ? "peopleHome.quiet.failed"
      : sorting
        ? "peopleHome.quiet.sorting"
        : others.approvals + others.accounts > 0
          ? "peopleHome.quiet.check"
          : "peopleHome.quiet.none";

  return (
    <div className="ph-two">
      <section aria-label={t("peopleHome.group.next")} className="ph-letter">
        {next ? (
          <>
            <p className="ph-event-time">{time(next.startTime)}</p>
            <h2 className="ph-event-title">{next.title}</h2>
            <p className="ph-why">
              {[`${time(next.startTime)} – ${time(next.endTime)}`, next.location]
                .filter(Boolean)
                .join(", ")}
            </p>
            {join && (
              <a
                href={join}
                target="_blank"
                rel="noopener noreferrer"
                className="ph-second focus-ring"
              >
                {t("peopleHome.event.join")}
              </a>
            )}
          </>
        ) : (
          !calendar.loading && (
            <p className="ph-why">
              {t(calendar.failed ? "peopleHome.event.failed" : "peopleHome.event.none")}
            </p>
          )
        )}
        <LetterRows
          title={t("peopleHome.event.later")}
          rows={rest.map((event) => ({
            key: event.id,
            who: time(event.startTime),
            text: event.title,
            time: "",
            href: "/calendar",
          }))}
        />
      </section>
      <section aria-labelledby="people-question" className="ph-answer">
        <AskSide
          context={null}
          label={t("peopleHome.ask.day")}
          chips={[t("peopleHome.ask.tomorrow")]}
        >
          <h1 id="people-question" ref={headingRef} tabIndex={-1} className="ph-question">
            {t(title)}
          </h1>
          {unsure && !loading && (
            <div className="ph-actions">
              <button type="button" onClick={people.retry} className="ph-second focus-ring">
                {t("today.retry")}
              </button>
            </div>
          )}
          {sorting && !loading && (
            <p role="status" className="ph-why">
              {t("today.needsYou.sorting")}
            </p>
          )}
          <div className="ph-actions">
            {others.approvals > 0 && (
              <Link href="/assistant/approvals" className="ph-second focus-ring">
                {t("peopleHome.approvals", { count: String(others.approvals) })}
              </Link>
            )}
            {others.accounts > 0 && (
              <Link href={ACCOUNTS_SETTINGS_HREF} className="ph-second focus-ring">
                {t("peopleHome.accounts", { count: String(others.accounts) })}
              </Link>
            )}
          </div>
          <LetterRows
            title={t("lane.name.QUEUE")}
            rows={queue.emails.slice(0, QUEUE_ROWS).map((email) => ({
              key: email.id,
              who: email.from.replace(/<[^>]*>/, "").trim() || email.from,
              text: email.subject,
              time: "",
              href: `/email/${encodeURIComponent(email.id)}`,
            }))}
          />
          <div className="ph-actions ph-actions-quiet">
            {queue.total > QUEUE_ROWS && (
              <Link
                href={MAIL_HREF}
                onClick={() => preselectMailLane("QUEUE")}
                className="ph-ghost focus-ring"
              >
                {t("peopleHome.queue.all", { count: String(queue.total) })}
              </Link>
            )}
            <Link href={FULL_BRIEF_HREF} className="ph-ghost focus-ring">
              {t("today.v3.brief.full")}
            </Link>
          </div>
        </AskSide>
      </section>
    </div>
  );
}
