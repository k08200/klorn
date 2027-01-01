"use client";

/**
 * Today under SHELL_V3 (shell-ia.md §4, §11 S2). One question, one place:
 * Today answers, in order —
 *
 *   1. "Is there anything for me, and how much?" — the header line
 *      `Mon, Dec 14 · 3 meetings · 4 need you`, the count being the server's
 *      `needsYouCount` (the app's one number);
 *   2. "What is it, and can I deal with it now?" — Needs you, ranked, one
 *      primary action per row (approvals open a review sheet here);
 *   3. "What happened and what is coming?" — the Brief paragraph (Full brief
 *      → /today/brief) and Your day (the calendar rail);
 *   4. "Where is the rest?" — Later today (QUEUE's top rows) and Filed (INFO,
 *      one row) → Mail.
 *
 * Approvals and the briefing moved here from the Assistant hub; the old
 * Assistant card is gone (the ask box is the Assistant panel's job) and the
 * customer-replies block folds into Needs you (reply deadlines rank first).
 * With SHELL_V3 off Today is today-view.tsx, untouched.
 */

import { useRouter } from "next/navigation";
import { AiAllowanceBanner } from "../../components/ai-allowance-banner";
import { AlertHealthBanner } from "../../components/alert-health-banner";
import { ChecklistBlock } from "../../components/checklist/home-block";
import { MailTidyNotice } from "../../components/mail-tidy-notice";
import { PAGE_SHELL } from "../../components/page-shell";
import { TrialEndingBanner } from "../../components/trial-ending-banner";
import EmptyState from "../../components/ui/empty-state";
import { useAuth } from "../../lib/auth";
import { filesEnabled } from "../../lib/home";
import { useT } from "../../lib/i18n";
import { useConnectedAccounts } from "../../lib/use-connected-accounts";
import { useMediaQuery } from "../../lib/use-media-query";
import { useDisplayTimeZone } from "../../lib/use-time-zone";
import { meetingCount } from "./brief-model";
import { CalendarColumn } from "./calendar-column";
import { DueSoonGroup } from "./due-soon";
import { RecentFilesBlock } from "./files-block";
import { InfoRow, LaneBlock, type TimeContext } from "./mail-column";
import { NeedsYou } from "./needs-you";
import { needYouPhrase } from "./needs-you-model";
import { PhoneToday } from "./phone-today";
import { TodayBrief } from "./today-brief";
import { longDate } from "./today-header";
import { useNow } from "./today-view";
import { useNeedsYou } from "./use-needs-you";
import { useRefreshOnNewMail, useTodayEvents } from "./use-today-data";

const PHONE_QUERY = "(max-width: 599.98px)";
const COVER_QUERY = "(max-width: 359.98px)";
/** First run with nothing connected: the onboarding connect step, not Settings (§4.4). */
export const CONNECT_HREF = "/onboarding";

export function TodayV3View() {
  const { t, locale } = useT();
  const { user, hasMailSource } = useAuth();
  const router = useRouter();
  const now = useNow();
  const timeZone = useDisplayTimeZone();
  const time: TimeContext = { now, locale, timeZone };
  const noSource = hasMailSource === false;
  const accounts = useConnectedAccounts(!noSource);
  const needsYou = useNeedsYou(locale, !noSource);
  useRefreshOnNewMail();
  const phone = useMediaQuery(PHONE_QUERY);
  const cover = useMediaQuery(COVER_QUERY);
  const accountCount = accounts.accounts.length;

  if (noSource) {
    return (
      <div className={`${PAGE_SHELL} flex flex-col gap-6`}>
        <TodayV3Header time={time} needsYou={null} />
        <EmptyState
          headingLevel="h2"
          title={t("today.connect.title")}
          description={t("today.connect.body")}
          primaryAction={{
            label: t("today.connect.action"),
            onClick: () => router.push(CONNECT_HREF),
          }}
          className="rounded-card bg-surface-panel ring-1 ring-hairline"
        />
      </div>
    );
  }

  const needsYouBlock = (
    <NeedsYou
      needsYou={needsYou}
      accountCount={accountCount}
      firstSync={accounts.accounts.some((account) => account.health === "syncing")}
      time={time}
    />
  );

  if (phone) {
    return (
      <PhoneToday
        time={time}
        accounts={accounts}
        compact={cover}
        v3={{ needsYou: needsYouBlock, brief: <TodayBrief /> }}
      />
    );
  }

  return (
    <div className={`${PAGE_SHELL} flex flex-col gap-6`}>
      <TodayV3Header time={time} needsYou={needsYou.data} />
      <MailTidyNotice summary />
      <DueSoonGroup accounts={accounts.accounts} />
      <div className="ck-card empty:hidden">
        <ChecklistBlock />
      </div>
      <AlertHealthBanner place="today" />
      <AiAllowanceBanner />
      <TrialEndingBanner />
      <div className="@container">
        <div className="flex flex-col gap-7 @min-[912px]:grid @min-[912px]:grid-cols-[minmax(560px,1fr)_320px] @min-[912px]:items-start @min-[912px]:gap-8">
          <div className="flex min-w-0 flex-col gap-7">
            {needsYouBlock}
            <TodayBrief />
            {/* Later today and Filed: plain wrappers, so the blocks' own
                one-column `order` classes do not reorder this column. */}
            <div className="flex min-w-0 flex-col gap-7">
              <LaneBlock lane="QUEUE" accounts={accounts.accounts} time={time} />
              <InfoRow />
            </div>
          </div>
          <aside aria-label={t("today.rail.label")} className="flex min-w-0 flex-col gap-5">
            <CalendarColumn time={time} />
            {filesEnabled(user) && <RecentFilesBlock timeZone={time.timeZone} />}
          </aside>
        </div>
      </div>
    </div>
  );
}

/** `Today  Mon, Dec 14 · 3 meetings · 4 need you`. */
function TodayV3Header({
  time,
  needsYou,
}: {
  time: TimeContext;
  needsYou: Parameters<typeof needYouPhrase>[0];
}) {
  const { t } = useT();
  const calendar = useTodayEvents(time.now, time.timeZone, true);
  const meetings = calendar.loading || calendar.failed ? null : meetingCount(calendar.events);
  const phrase = needYouPhrase(needsYou);
  return (
    <header className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
      <h1 className="text-role-page text-ink">{t("nav.v2.today")}</h1>
      <p className="text-role-body tabular-nums text-ink-3">
        <time dateTime={time.now.toISOString().slice(0, 10)}>{longDate(time)}</time>
        {meetings !== null && meetings > 0 && (
          <>
            {" · "}
            {t(meetings === 1 ? "today.brief.meetings.one" : "today.brief.meetings.many", {
              count: String(meetings),
            })}
          </>
        )}
        {phrase && (
          <>
            {" · "}
            <span className={phrase.count !== "0" ? "text-ink-2" : ""}>
              {t(phrase.key, { count: phrase.count })}
            </span>
          </>
        )}
      </p>
    </header>
  );
}
