"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ALL_ACCOUNTS } from "../../app/email/_v2/model";
import { useStateCounts } from "../../app/email/_v2/use-state-counts";
import { MAIL_HREF, preselectMailLane, preselectMailState } from "../../app/today/mail-link";
import { eventPhase, orderEvents } from "../../app/today/model";
import { useLaneMail, useTodayEvents } from "../../app/today/use-today-data";
import { useAuth } from "../../lib/auth";
import { TODAY_HOME } from "../../lib/home";
import { useT } from "../../lib/i18n";
import { fourStatesOn, STATE_NAME_KEY } from "../../lib/mail-state";
import {
  type HomePerson,
  headline,
  isDueNow,
  needsDeed,
  type PersonAwaited,
  type PersonWaiting,
  subjectTopic,
  timeWords,
  whenWords,
} from "../../lib/people-home";
import { ACCOUNTS_SETTINGS_HREF, PHONE_QUERY } from "../../lib/shell-v3";
import { useMediaQuery } from "../../lib/use-media-query";
import { Icon, Icons } from "../icons";
import { Face } from "./face";
import { type PeopleState, usePeopleHome } from "./people-context";

/** Faces before "N more", which opens the rest in place. */
const FACES = { waiting: 4, awaited: 2 } as const;

/**
 * The number Mail shows for what is mine, and the badge: one number everywhere. Nothing is
 * said to be missing while mail still waits to be read.
 */
function statesHeadline(
  { needsYouCount, loading, failed, incomplete, others }: PeopleState,
  unsorted: number,
) {
  const count = `${needsYouCount ?? 0}`;
  if (loading) return { key: "peopleHome.headline.loading", count, topic: undefined };
  if (failed || incomplete || needsYouCount === null) {
    return { key: "peopleHome.headline.unknown", count, topic: undefined };
  }
  const checks = others.approvals + others.accounts;
  if (needsYouCount === 0 && checks > 0) {
    return { key: "peopleHome.headline.check", count: `${checks}`, topic: undefined };
  }
  if (needsYouCount === 0 && unsorted > 0) {
    return { key: "state.home.sorting", count: `${unsorted}`, topic: undefined };
  }
  const key = needsYouCount === 0 ? "none" : needsYouCount === 1 ? "one" : "many";
  return { key: `state.home.${key}`, count, topic: undefined };
}

/** They did not answer in time: the matter is the user's own again. */
const isLate = (person: PersonAwaited): boolean => person.sent.some((mail) => mail.late === true);

/** The open person stays on the strip even when they are past the last face. */
function facesOf<P extends HomePerson>(people: readonly P[], limit: number, openKey?: string): P[] {
  const shown = people.slice(0, limit);
  const open = people.find((person) => person.key === openKey);
  return open && !shown.includes(open) ? [...shown.slice(0, limit - 1), open] : shown;
}

function FaceButton({
  person,
  emailId,
  subject,
  when,
  why,
  urgent,
  selected,
  onSelect,
}: {
  person: HomePerson;
  /** The mail the photo is asked for; none for someone the user waits for. */
  emailId?: string;
  subject: string;
  when: string | null;
  why?: string | null;
  urgent: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li className="contents">
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        data-urgent={urgent || undefined}
        data-testid="people-face"
        title={subject}
        className="ph-person focus-ring"
      >
        <Face name={person.name} size="lg" emailId={emailId} />
        <span className="ph-person-text">
          <span className="ph-name">{person.name}</span>
          <span className="ph-topic">{subjectTopic(subject) ?? subject}</span>
          {when && <span className={urgent ? "ph-when ph-urgent" : "ph-when"}>{when}</span>}
          {why && <span className="ph-reason">{why}</span>}
        </span>
      </button>
    </li>
  );
}

function Tile({
  group,
  tile,
  title,
  note,
  href,
  onClick,
}: {
  group: string;
  tile: React.ReactNode;
  title: string;
  note?: string | null;
  href: string;
  onClick?: () => void;
}) {
  return (
    <div className="ph-group ph-group-tile">
      <p className="ph-group-label">{group}</p>
      <Link href={href} onClick={onClick} className="ph-tile focus-ring">
        <span aria-hidden="true" className="ph-tile-art">
          {tile}
        </span>
        <span className="ph-name">{title}</span>
        {note && <span className="ph-topic">{note}</span>}
      </Link>
    </div>
  );
}

/** A calendar leaf: "12월 / 25일", "오후 / 2:30". */
function Leaf({ top, main }: { top: string; main: string }) {
  return (
    <>
      {top && <span className="ph-tile-top">{top}</span>}
      <span className="ph-tile-main" data-long={main.length > 3 || undefined}>
        {main}
      </span>
    </>
  );
}

function DayLeaf({ value, locale, timeZone }: { value: string; locale: string; timeZone: string }) {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(at);
  return <Leaf top={part({ month: "short" })} main={part({ day: "numeric" })} />;
}

function TimeLeaf({
  value,
  locale,
  timeZone,
}: {
  value: string;
  locale: string;
  timeZone: string;
}) {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const parts = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).formatToParts(at);
  const main = parts.filter((p) => p.type !== "dayPeriod").map((p) => p.value);
  return (
    <Leaf
      top={parts.find((p) => p.type === "dayPeriod")?.value ?? ""}
      main={main.join("").trim()}
    />
  );
}

/** The strip's quiet end: a deadline nobody's face carries, the next event, Queue. */
function Tiles({ people, compact }: { people: PeopleState; compact: boolean }) {
  const { t, locale } = useT();
  const { clock, deadlines, others } = people;
  const calendar = useTodayEvents(clock.now, clock.timeZone, true);
  const states = fourStatesOn(useAuth().user);
  const queue = useLaneMail("QUEUE", !states);
  const see = useStateCounts(ALL_ACCOUNTS, states)?.see ?? 0;
  const next = orderEvents(calendar.events).find((event) => {
    const phase = eventPhase(event, clock.now);
    return phase === "now" || phase === "upcoming";
  });
  const [deadline] = deadlines;
  // The low row has no calendar leaf: the line under the name says the day or the hour.
  const dueDay =
    deadline &&
    whenWords(
      {
        dueAt: deadline.dueAt,
        dueTimeKnown: deadline.dueTimeKnown,
        overdue: deadline.dueBucket === "overdue",
        receivedAt: null,
      },
      locale,
      clock,
    );
  const queued = states ? see : queue.loading || queue.failed ? 0 : queue.total;
  return (
    <>
      {others.approvals > 0 && (
        <Tile
          group={t("peopleHome.group.approvals")}
          tile={<Icon icon={Icons.check} size={24} />}
          title={t("peopleHome.approvals", { count: String(others.approvals) })}
          href="/assistant/approvals"
        />
      )}
      {others.accounts > 0 && (
        <Tile
          group={t("peopleHome.group.accounts")}
          tile={<Icon icon={Icons.settings} size={24} />}
          title={t("peopleHome.accounts", { count: String(others.accounts) })}
          href={ACCOUNTS_SETTINGS_HREF}
        />
      )}
      {deadline && (
        <Tile
          group={t("peopleHome.group.due")}
          tile={<DayLeaf value={deadline.dueAt} locale={locale} timeZone={clock.timeZone} />}
          title={deadline.title}
          note={
            compact
              ? dueDay && t(dueDay.key, dueDay.vars)
              : deadlines.length > 1
                ? t("peopleHome.due.more", { count: String(deadlines.length - 1) })
                : undefined
          }
          href={
            deadline.emailId
              ? `/email/${encodeURIComponent(deadline.emailId)}?markRead=false&queue=all`
              : MAIL_HREF
          }
        />
      )}
      {next && (
        <Tile
          group={t("peopleHome.group.next")}
          tile={<TimeLeaf value={next.startTime} locale={locale} timeZone={clock.timeZone} />}
          title={next.title}
          note={compact ? timeWords(next.startTime, locale, clock) : (next.location ?? undefined)}
          href="/calendar"
        />
      )}
      {queued > 0 && (
        <Tile
          group={t(states ? STATE_NAME_KEY.see : "lane.name.QUEUE")}
          tile={
            <span className="ph-pile">
              <span />
              <span />
              <span />
            </span>
          }
          title={t(states ? "state.home.pile" : "peopleHome.queue", { count: String(queued) })}
          note={states ? null : t("peopleHome.queue.note")}
          href={MAIL_HREF}
          onClick={() => (states ? preselectMailState("see") : preselectMailLane("QUEUE"))}
        />
      )}
    </>
  );
}

/**
 * The people strip (founder design v10): who waits for the user, who the user
 * waits for, and what is next. Full on Home; on Mail and Calendar one low row
 * of the same faces, each leading back to Home with that person open.
 */
export function PeopleStrip({ compact }: { compact: boolean }) {
  const { t, locale } = useT();
  const people = usePeopleHome();
  const router = useRouter();
  const pathname = usePathname();
  const rootRef = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  // The "more" button is gone once it opened: focus goes to the first new face.
  useEffect(() => {
    if (!all) return;
    const faces = rootRef.current?.querySelectorAll<HTMLElement>('[data-testid="people-face"]');
    faces?.[FACES.waiting - 1]?.focus();
  }, [all]);
  const ready = people !== null;
  const { user, hasMailSource } = useAuth();
  const states = fourStatesOn(user);
  const phone = useMediaQuery(PHONE_QUERY);
  const shown = states && phone ? people?.wantsAnswers : !compact;
  const unsorted = useStateCounts(ALL_ACCOUNTS, states)?.unsorted ?? 0;
  const openKey = shown ? people?.selected?.key : undefined;

  // The sheet's pointer sits under the open face, wherever the strip scrolled it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: openKey and the lists move the open face
  useEffect(() => {
    const root = rootRef.current;
    const frame = root?.closest<HTMLElement>("[data-people-home]");
    if (!root || !frame) return;
    const place = () => {
      const face = root.querySelector('[aria-pressed="true"]')?.getBoundingClientRect();
      const box = root.getBoundingClientRect();
      const x = face ? face.left + face.width / 2 : -1;
      const visible = face !== undefined && x > box.left && x < box.right;
      frame.style.setProperty("--ph-pointer", visible ? `${x}px` : "-100px");
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(root);
    root.addEventListener("scroll", place, { passive: true, capture: true });
    return () => {
      observer.disconnect();
      root.removeEventListener("scroll", place, { capture: true });
      frame.style.removeProperty("--ph-pointer");
    };
  }, [openKey, compact, people?.waiting, people?.awaited]);

  // A tile that would be cut at the edge is left out, the last one first: Mail
  // and Calendar have what it says. Faces scroll. On a phone everything scrolls.
  useEffect(() => {
    const pane = rootRef.current?.querySelector<HTMLElement>(".ph-scroll");
    if (!pane) return;
    const fit = () => {
      const tiles = [...pane.querySelectorAll<HTMLElement>(".ph-group-tile")];
      for (const tile of tiles) tile.hidden = false;
      if (window.matchMedia(PHONE_QUERY).matches) return;
      for (const tile of tiles.reverse()) {
        if (pane.scrollWidth <= pane.clientWidth) break;
        tile.hidden = true;
      }
    };
    fit();
    const resized = new ResizeObserver(fit);
    resized.observe(pane);
    // Tiles and faces come and go with their data.
    const changed = new MutationObserver(fit);
    changed.observe(pane, { childList: true, subtree: true, characterData: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, [ready]);

  // Without an account nobody can be said to wait, or not to.
  if (!people || hasMailSource === false) return null;
  const { clock, others } = people;
  const late = people.awaited.filter(isLate);
  const awaited = people.awaited.filter((person) => !isLate(person));
  // On a phone the strip is the list itself: a face for each matter, not for each person.
  const waiting =
    states && phone
      ? people.waiting.flatMap((person) =>
          person.mails.map((mail, index) =>
            index === 0
              ? { ...person, mails: [mail] }
              : { ...person, key: `${person.key} ${mail.emailId}`, mails: [mail] },
          ),
        )
      : people.waiting;
  const title = states
    ? statesHeadline(people, unsorted)
    : headline(
        { ...people, people: waiting, others: others.approvals + others.accounts },
        clock,
        locale,
      );
  const open = (key: string) => {
    // On a phone a matter opens as it does from Mail's list.
    const person = states && phone ? waiting.find((one) => one.key === key) : undefined;
    if (person) {
      router.push(`/email/${encodeURIComponent(person.mails[0].emailId)}?state=mine`);
      return;
    }
    people.select(key);
    if (pathname !== TODAY_HOME) router.push(TODAY_HOME);
  };

  const waitingFace = (person: PersonWaiting) => {
    const mail = person.mails.find((m) => isDueNow(m, clock)) ?? person.mails[0];
    const when = whenWords(mail, locale, clock);
    // A face is 96px wide on a phone: "Today 11:40 AM" does not fit, the time does.
    const arrivedToday = when?.key === "peopleHome.when.today" ? when.vars?.time : undefined;
    return (
      <FaceButton
        key={person.key}
        person={person}
        // The open mail when it is theirs: a caution on it takes the photo here too.
        emailId={(person.mails.find((m) => m.emailId === people.openId) ?? mail).emailId}
        subject={mail.title}
        // With the states the reason stands here; when it came is on the open mail.
        when={states && !mail.dueAt ? null : when && (arrivedToday ?? t(when.key, when.vars))}
        why={states ? mail.why : null}
        urgent={when?.urgent === true}
        selected={person.key === openKey}
        onSelect={() => open(person.key)}
      />
    );
  };
  const awaitedFace = (person: PersonAwaited) => (
    <FaceButton
      key={person.key}
      person={person}
      subject={person.sent[0].subject}
      when={
        person.sent[0].daysWaiting === 0
          ? t("state.home.sentToday")
          : t("peopleHome.when.waitingDays", { days: String(person.sent[0].daysWaiting) })
      }
      urgent={false}
      selected={person.key === openKey}
      onSelect={() => open(person.key)}
    />
  );
  // "2 more" takes a face's place, so the strip keeps its width.
  const room =
    all || states || waiting.length <= FACES.waiting ? waiting.length : FACES.waiting - 1;
  const hidden = waiting.length - room;

  return (
    <div
      className="ph-crowd"
      data-compact={compact || undefined}
      data-states={states || undefined}
      data-empty={(states && waiting.length + people.awaited.length === 0) || undefined}
    >
      <p className="ph-headline" data-testid="people-headline">
        <span className="ph-headline-lead">{t(`${title.key}.lead`)}</span>{" "}
        <span>{t(title.key, { count: title.count, topic: title.topic ?? "" })}</span>
      </p>
      {/* A section, not a toolbar: Tab walks the faces in reading order. */}
      <section ref={rootRef} aria-label={t("peopleHome.strip")} className="ph-strip">
        <div className="ph-scroll">
          {waiting.length + late.length > 0 && (
            <div className="ph-group">
              <p className="ph-group-label">
                {t(
                  states
                    ? STATE_NAME_KEY.mine
                    : needsDeed(waiting)
                      ? "peopleHome.group.turn"
                      : "peopleHome.group.waiting",
                )}
              </p>
              <ul className="ph-faces">
                {facesOf(waiting, room, openKey).map(waitingFace)}
                {late.map(awaitedFace)}
                {hidden > 0 && (
                  <li className="contents">
                    <button
                      type="button"
                      onClick={() => setAll(true)}
                      data-testid="people-more"
                      className="ph-person focus-ring"
                    >
                      <span aria-hidden="true" className="ph-face ph-face-lg ph-face-more">
                        +{hidden}
                      </span>
                      <span className="ph-person-text">
                        <span className="ph-name">
                          {t("peopleHome.more", { count: String(hidden) })}
                        </span>
                      </span>
                    </button>
                  </li>
                )}
              </ul>
            </div>
          )}
          {awaited.length > 0 && (
            <div className="ph-group">
              <p className="ph-group-label">
                {t(states ? STATE_NAME_KEY.waiting : "peopleHome.group.awaited")}
              </p>
              <ul className="ph-faces">
                {facesOf(awaited, states ? awaited.length : FACES.awaited, openKey).map(
                  awaitedFace,
                )}
              </ul>
            </div>
          )}
          <Tiles people={people} compact={compact} />
        </div>
      </section>
    </div>
  );
}
