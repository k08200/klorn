"use client";

import Link from "next/link";
import { useRef } from "react";
import { MAIL_HREF, preselectMailLane } from "../../app/today/mail-link";
import { eventPhase, orderEvents } from "../../app/today/model";
import { FULL_BRIEF_HREF } from "../../app/today/needs-you-model";
import { useLaneMail, useTodayEvents } from "../../app/today/use-today-data";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { fourStatesOn } from "../../lib/mail-state";
import { safeMeetingHref } from "../../lib/meeting-link";
import { whenWords } from "../../lib/people-home";
import { ACCOUNTS_SETTINGS_HREF } from "../../lib/shell-v3";
import { Icon, Icons } from "../icons";
import { AskSide } from "./ask-side";
import { LetterHead, LetterRows } from "./letter";
import { type PeopleState, useOpenedFocus } from "./people-context";
import { useMeetingQuestions } from "./use-mail";

const QUEUE_ROWS = 5;

/** Nobody waits, or the list is not here yet: say which, and what comes next. */
export function QuietSheet({ people }: { people: PeopleState }) {
  const { t, locale } = useT();
  const { initSync, user } = useAuth();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useOpenedFocus(headingRef);
  const { clock, loading, failed, incomplete, others } = people;
  const calendar = useTodayEvents(clock.now, clock.timeZone, true);
  // With the four states these are not a list of their own: Mail holds them.
  const queue = useLaneMail("QUEUE", !fourStatesOn(user));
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
  const check = others.approvals + others.accounts > 0;
  const asked = useMeetingQuestions(loading ? undefined : next?.id);
  // What is wrong or waits for a check goes first.
  const meeting = loading || unsure || sorting || check ? null : asked;
  const sent =
    meeting &&
    whenWords({ dueAt: null, overdue: false, receivedAt: meeting.receivedAt }, locale, clock);
  const title = loading
    ? "peopleHome.quiet.loading"
    : unsure
      ? "peopleHome.quiet.failed"
      : sorting
        ? "peopleHome.quiet.sorting"
        : check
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
          context={
            meeting ? { kind: "email", emailId: meeting.emailId, label: meeting.from } : null
          }
          label={t(meeting ? "peopleHome.ask.mail" : "peopleHome.ask.day")}
          chips={
            meeting
              ? [t("peopleHome.ask.prepare"), t("peopleHome.ask.history")]
              : [t("peopleHome.ask.tomorrow")]
          }
        >
          {meeting && (
            <LetterHead
              name={meeting.from}
              note={t("peopleHome.meeting.mail")}
              time={sent && t(sent.key, sent.vars)}
            />
          )}
          <h1 id="people-question" ref={headingRef} tabIndex={-1} className="ph-question">
            {meeting
              ? t(
                  meeting.questions.length === 1
                    ? "peopleHome.meeting.question"
                    : "peopleHome.meeting.questions",
                  { count: String(meeting.questions.length) },
                )
              : t(title)}
          </h1>
          {meeting && (
            <>
              <ol className="ph-asks" data-testid="people-meeting-questions">
                {meeting.questions.map((question) => (
                  <li key={question}>{question}</li>
                ))}
              </ol>
              <Link
                href={`/email/${encodeURIComponent(meeting.emailId)}`}
                className="ph-link focus-ring"
              >
                {t("peopleHome.letter.open")}
                <Icon icon={Icons.disclosure} size={16} />
              </Link>
            </>
          )}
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
            rows={(meeting ? [] : queue.emails).slice(0, QUEUE_ROWS).map((email) => ({
              key: email.id,
              who: email.from.replace(/<[^>]*>/, "").trim() || email.from,
              text: email.subject,
              time: "",
              href: `/email/${encodeURIComponent(email.id)}`,
            }))}
          />
          <div className="ph-actions ph-actions-quiet">
            {(meeting ? queue.total > 0 : queue.total > QUEUE_ROWS) && (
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
