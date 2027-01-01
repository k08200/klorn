"use client";

import "../../app/mail-states.css";
import Link from "next/link";
import { ALL_ACCOUNTS } from "../../app/email/_v2/model";
import { useMailList } from "../../app/email/_v2/use-mail-list";
import { useStateCounts } from "../../app/email/_v2/use-state-counts";
import { CalendarColumn } from "../../app/today/calendar-column";
import { MAIL_HREF, preselectMailState } from "../../app/today/mail-link";
import { useT } from "../../lib/i18n";
import { STATE_NAME_KEY } from "../../lib/mail-state";
import { useMediaQuery } from "../../lib/use-media-query";
import { Icon, Icons } from "../icons";
import { MatterRow } from "../mail-state/matter-row";
import { StateGlyph } from "../mail-state/state-glyph";
import Button from "../ui/button";
import { Skeleton, SkeletonGroup } from "../ui/skeleton";
import { MailSheet } from "./mail-sheet";
import type { PeopleState } from "./people-context";
import type { ReportScam } from "./report-scam";
import { WaitingSheet } from "./waiting-sheet";

const ROWS = 3;
/** From here the open mail stands beside the day. */
const WIDE = "(min-width: 70rem)";
const MINE = {
  lane: "ALL",
  state: "mine",
  account: ALL_ACCOUNTS,
  filter: "none",
  search: "",
} as const;

/** What is mine: the first rows of Mail's own list, in its order, and the way to all of it. */
function MineRows({ people }: { people: PeopleState }) {
  const { t, locale } = useT();
  const list = useMailList(MINE, false, true);
  const counts = useStateCounts(ALL_ACCOUNTS);
  const rows = list.emails.filter(({ id }) => !people.hidden.has(id)).slice(0, ROWS);
  const count = people.needsYouCount ?? counts?.mine ?? null;
  return (
    <section aria-labelledby="sh-mine" data-testid="home-mine">
      <div className="sh-head">
        <h2 id="sh-mine">
          {t(STATE_NAME_KEY.mine)}
          {count !== null && ` ${new Intl.NumberFormat(locale).format(count)}`}
        </h2>
        {count !== null && count > rows.length && (
          <Link
            href={MAIL_HREF}
            onClick={() => preselectMailState("mine")}
            className="sh-more focus-ring"
          >
            {t("state.group.all")}
            <Icon icon={Icons.disclosure} size={16} />
          </Link>
        )}
      </div>
      {list.loading ? (
        <SkeletonGroup label={t("peopleHome.quiet.loading")} className="flex flex-col gap-6 py-3">
          <Skeleton width="w-4/5" />
          <Skeleton width="w-3/5" />
          <Skeleton width="w-4/5" />
        </SkeletonGroup>
      ) : list.failed ? (
        <div role="alert" className="sh-failed">
          <p>{t("peopleHome.quiet.failed")}</p>
          <Button variant="secondary" onClick={() => void list.refresh()}>
            {t("common.tryAgain")}
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <p className="sh-none">{t("state.empty.mine")}</p>
      ) : (
        <ul className="ms-rows">
          {rows.map((email) => (
            <li key={email.id}>
              <MatterRow
                email={email}
                clock={people.clock}
                href={`/email/${encodeURIComponent(email.id)}?state=mine`}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** On a phone the faces above are the list: here only what they cannot say. */
function PhoneRest({ people }: { people: PeopleState }) {
  const { t, locale } = useT();
  const count = people.needsYouCount ?? 0;
  const shown =
    people.waiting.reduce((sum, { mails }) => sum + mails.length, 0) +
    people.awaited.flatMap(({ sent }) => sent).filter((mail) => mail.late === true).length;
  if (people.failed) {
    return (
      <div role="alert" className="sh-failed">
        <p>{t("peopleHome.quiet.failed")}</p>
        <Button variant="secondary" onClick={people.retry}>
          {t("common.tryAgain")}
        </Button>
      </div>
    );
  }
  if (people.loading || count <= shown) return null;
  return (
    <Link href={MAIL_HREF} onClick={() => preselectMailState("mine")} className="sh-see focus-ring">
      <StateGlyph state="mine" />
      {`${t(STATE_NAME_KEY.mine)} ${new Intl.NumberFormat(locale).format(count)} · ${t("state.group.all")}`}
      <Icon icon={Icons.disclosure} size={16} />
    </Link>
  );
}

/** "To read 8", at the quiet end: nothing there asks for anything. */
function SeeOnly() {
  const { t, locale } = useT();
  const see = useStateCounts(ALL_ACCOUNTS)?.see ?? 0;
  if (see === 0) return null;
  return (
    <Link href={MAIL_HREF} onClick={() => preselectMailState("see")} className="sh-see focus-ring">
      <StateGlyph state="see" />
      {t("state.home.see", { count: new Intl.NumberFormat(locale).format(see) })}
      <Icon icon={Icons.disclosure} size={16} />
    </Link>
  );
}

/**
 * Home with the four states (FOUR_STATES_ENABLED). On a phone: under the faces the day and
 * the quiet end. In a wide window the faces above already list the people, so the day stands
 * beside the open mail and its answer. Someone the user waits for opens in both.
 */
export function StatesHome({ people, scam }: { people: PeopleState; scam: ReportScam }) {
  const { t, locale } = useT();
  const wide = useMediaQuery(WIDE);
  const { selected, clock } = people;
  const asked = selected?.side === "them" && (wide || people.wantsAnswers);
  const open = asked ? (
    <WaitingSheet key={selected.key} person={selected} />
  ) : wide && selected?.side === "me" ? (
    <MailSheet key={selected.key} person={selected} scam={scam} />
  ) : null;
  const day = (
    <div className="sh-day">
      <CalendarColumn time={{ now: clock.now, timeZone: clock.timeZone, locale }} />
    </div>
  );
  if (!wide && open) {
    return (
      <div className="sh-open">
        <Button variant="ghost" onClick={people.close} className="sh-back">
          <Icon icon={Icons.back} size={16} />
          {t(STATE_NAME_KEY.mine)}
        </Button>
        {open}
      </div>
    );
  }
  return (
    <div className="sh" data-open={open !== null || undefined}>
      {day}
      {wide ? (
        <div className="sh-main">{open ?? <MineRows people={people} />}</div>
      ) : (
        <PhoneRest people={people} />
      )}
      {!open && <SeeOnly />}
    </div>
  );
}
