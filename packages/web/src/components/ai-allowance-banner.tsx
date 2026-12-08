"use client";

import { useEffect, useId, useState } from "react";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import {
  allowanceBannerNeedsRead,
  allowanceResetTime,
  isFreeUser,
  markAllowanceBannerSeen,
  readAllowanceBannerSeen,
  shouldShowAllowanceBanner,
} from "../lib/pro-moments";
import { useBillingOffer } from "../lib/use-billing-offer";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import { ProOfferActions } from "./pro-trial-offer";
import Button from "./ui/button";

/**
 * Paid-launch B1: a Free user whose daily AI allowance is used up sees one
 * banner on Today / Inbox, once per allowance day. It says what paused and
 * until when, what Pro adds, and offers the trial. It is remembered as shown
 * the moment it renders, so it does not come back that day whether or not it
 * was dismissed; Dismiss hides it at once. Renders nothing for entitled users
 * (no request is made), while the paywall is off, while allowance is left, or
 * when the status cannot be read.
 */
export function AiAllowanceBanner({ className = "" }: { className?: string }) {
  const { t, locale } = useT();
  const { user } = useAuth();
  const timeZone = useDisplayTimeZone();
  const titleId = useId();
  const free = isFreeUser(user);
  const userId = user?.id ?? null;
  // undefined until this browser's memory is read (client-side, after mount).
  const [seenFor, setSeenFor] = useState<string | null | undefined>(undefined);
  // No request for entitled users, nor once the banner was shown today.
  const { aiAllowance } = useBillingOffer(
    free && seenFor !== undefined && allowanceBannerNeedsRead(seenFor, new Date()),
  );
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (userId) setSeenFor(readAllowanceBannerSeen(userId));
  }, [userId]);

  const visible =
    free &&
    seenFor !== undefined &&
    !dismissed &&
    shouldShowAllowanceBanner(aiAllowance, seenFor ?? null);
  const resetsAt = visible ? aiAllowance?.resetsAt : undefined;

  // Shown once is shown for the day: the next visit today stays quiet.
  useEffect(() => {
    if (userId && resetsAt) markAllowanceBannerSeen(userId, resetsAt);
  }, [userId, resetsAt]);

  if (!visible || !aiAllowance) return null;
  const time = allowanceResetTime(aiAllowance.resetsAt, locale, timeZone);

  return (
    <section
      aria-labelledby={titleId}
      className={`rounded-card border border-state-info-line bg-state-info-bg p-4 ${className}`}
    >
      <h2 id={titleId} className="text-role-body font-semibold text-ink">
        {t("proMoment.aiAllowance.title")}
      </h2>
      <p className="mt-1 text-role-meta text-ink">
        {time ? t("proMoment.aiAllowance.body", { time }) : t("proMoment.aiAllowance.bodyNoTime")}
      </p>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
        <ProOfferActions />
        <Button variant="ghost" size="lg" onClick={() => setDismissed(true)}>
          {t("common.dismiss")}
        </Button>
      </div>
    </section>
  );
}
