"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Fragment, Suspense, useEffect } from "react";
import { useRefreshOnNewMail } from "../../app/today/use-today-data";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { PHONE_QUERY } from "../../lib/shell-v3";
import { useMediaQuery } from "../../lib/use-media-query";
import { AiAllowanceBanner } from "../ai-allowance-banner";
import { AlertHealthBanner } from "../alert-health-banner";
import { ChecklistBlock } from "../checklist/home-block";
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
import { UnsentMail } from "./unsent-mail";
import { WaitingSheet } from "./waiting-sheet";

/** First run with nothing connected, as Today v3 does it. */
const CONNECT_HREF = "/onboarding";

/** `?waiting=<sent mail>`, from its reminder: opens the person that mail waits on. */
function OpenAwaited() {
  const people = usePeopleHome();
  const router = useRouter();
  const id = useSearchParams().get("waiting");
  const awaited = people?.awaited;
  const select = people?.select;
  useEffect(() => {
    const person = id && awaited?.find((one) => one.sent.some((mail) => mail.gmailId === id));
    if (!person) return;
    select?.(person.key);
    router.replace("/today");
  }, [id, awaited, select, router]);
  return null;
}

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
  const phone = useMediaQuery(PHONE_QUERY);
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
  // On a phone the notice would push the open mail's answer off the screen: it comes after it.
  // Keyed siblings, so the move never asks for its state again.
  const alerts = (
    <div key="alerts" className="ph-banners empty:hidden">
      <AlertHealthBanner place="today" />
    </div>
  );
  const sheet = (
    <Fragment key="sheet">
      {selected?.side === "me" && <MailSheet key={selected.key} person={selected} scam={scam} />}
      {selected?.side === "them" && <WaitingSheet key={selected.key} person={selected} />}
      {!selected && <QuietSheet people={people} />}
    </Fragment>
  );
  return (
    <div className="ph-home" data-testid="people-home">
      <Suspense fallback={null}>
        <OpenAwaited />
      </Suspense>
      <div className="ph-banners empty:hidden">
        <UnsentMail />
        <AiAllowanceBanner />
        <TrialEndingBanner />
        <MailTidyNotice summary quiet />
        {scam.notice}
      </div>
      <ChecklistBlock brief={selected !== null && selected !== undefined} />
      {phone && selected ? [sheet, alerts] : [alerts, sheet]}
      <BillRows />
      <CouponRows />
      <UndoSendToast />
    </div>
  );
}
