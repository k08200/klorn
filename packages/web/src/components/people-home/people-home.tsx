"use client";

import { useRouter } from "next/navigation";
import { useRefreshOnNewMail } from "../../app/today/use-today-data";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { AiAllowanceBanner } from "../ai-allowance-banner";
import { AlertHealthBanner } from "../alert-health-banner";
import { UndoSendToast } from "../mail/undo-send-toast";
import { MailTidyNotice } from "../mail-tidy-notice";
import { TrialEndingBanner } from "../trial-ending-banner";
import EmptyState from "../ui/empty-state";
import { BillRows } from "./bill-rows";
import { CouponRows } from "./coupon-rows";
import { MailSheet } from "./mail-sheet";
import { usePeopleHome } from "./people-context";
import { QuietSheet } from "./quiet-sheet";
import { useReportScam } from "./report-scam";
import { WaitingSheet } from "./waiting-sheet";

/** First run with nothing connected, as Today v3 does it. */
const CONNECT_HREF = "/onboarding";

/**
 * Home under PEOPLE_HOME (founder design v10): the open person's mail and its
 * answer. Who is open is the strip's choice (people-context.tsx).
 */
export function PeopleHome() {
  const { t } = useT();
  const { hasMailSource } = useAuth();
  const router = useRouter();
  const people = usePeopleHome();
  const scam = useReportScam(people);
  useRefreshOnNewMail();

  if (!people) return null;
  if (hasMailSource === false) {
    return (
      <EmptyState
        title={t("today.connect.title")}
        description={t("today.connect.body")}
        primaryAction={{
          label: t("today.connect.action"),
          onClick: () => router.push(CONNECT_HREF),
        }}
        className="m-10"
      />
    );
  }
  const { selected } = people;
  return (
    <div className="ph-home" data-testid="people-home">
      <div className="ph-banners empty:hidden">
        <AlertHealthBanner place="today" />
        <AiAllowanceBanner />
        <TrialEndingBanner />
        <MailTidyNotice summary quiet />
        {scam.notice}
      </div>
      {selected?.side === "me" && <MailSheet key={selected.key} person={selected} scam={scam} />}
      {selected?.side === "them" && <WaitingSheet key={selected.key} person={selected} />}
      {!selected && <QuietSheet people={people} />}
      <BillRows />
      <CouponRows />
      <UndoSendToast />
    </div>
  );
}
