"use client";

/**
 * Trial-ending banner (paid-launch B5): from two days before the Pro trial
 * ends, Today and Inbox say when, what happens then (Paddle charges, or —
 * with a cancel scheduled — Pro stops and nothing is charged; the native app
 * names no web price or provider), and where to change it. Dismissible; the dismissal holds for that trial end. Never shown
 * to a Free user: a trialing user is entitled, so it and the AI-allowance
 * banner never meet.
 */

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { isNativePlatform } from "../lib/native/capacitor";
import { PRO_PRICE_WEB } from "../lib/pricing";
import {
  freeTrialEndingSoon,
  markTrialBannerDismissed,
  readTrialBannerDismissed,
  trialEndingBodyKey,
  trialEndingSoon,
  trialEndMoment,
} from "../lib/trial-ending";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import Button from "./ui/button";

export function TrialEndingBanner({ className = "" }: { className?: string }) {
  const { user } = useAuth();
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const titleId = useId();
  const userId = user?.id ?? null;
  // undefined until storage has been read after mount (no SSR mismatch).
  const [dismissedFor, setDismissedFor] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    setDismissedFor(userId ? readTrialBannerDismissed(userId) : undefined);
  }, [userId]);

  const now = new Date();
  const ending =
    trialEndingSoon(user?.subscription, now) ?? freeTrialEndingSoon(user?.proTrialEndsAt, now);
  if (!userId || !ending || dismissedFor === undefined || dismissedFor === ending.endsAt) {
    return null;
  }

  const time = trialEndMoment(ending.endsAt, locale, timeZone);
  const dismiss = () => {
    markTrialBannerDismissed(userId, ending.endsAt);
    setDismissedFor(ending.endsAt);
  };

  return (
    <section
      aria-labelledby={titleId}
      className={`rounded-card border border-state-info-line bg-state-info-bg p-4 ${className}`}
    >
      <h2 id={titleId} className="text-role-body font-semibold text-ink">
        {time ? t("proMoment.trialEnding.title", { time }) : t("proMoment.trialEnding.titleNoTime")}
      </h2>
      <p className="mt-1 text-role-meta text-ink">
        {t(trialEndingBodyKey(ending, isNativePlatform()), { price: PRO_PRICE_WEB })}
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/billing"
          className="focus-ring inline-flex min-h-11 items-center rounded-control text-role-label text-accent-deep underline"
        >
          {t(ending.free ? "taste.seePro" : "proMoment.trialEnding.manage")}
        </Link>
        <Button variant="ghost" size="lg" onClick={dismiss}>
          {t("common.dismiss")}
        </Button>
      </div>
    </section>
  );
}
