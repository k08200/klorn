"use client";

/**
 * Trial-ending banner (paid-launch B5): from two days before the Pro trial
 * ends, Today and Inbox say when, what happens then (Paddle charges, or —
 * with a cancel scheduled — Pro stops and nothing is charged; the native app
 * names no web price or provider), and where to change it. The trial without a
 * card is announced once when it begins, too. Dismissible; the dismissal holds
 * for that beginning or that end. Never shown
 * to a Free user: a trialing user is entitled, so it and the AI-allowance
 * banner never meet.
 */

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { isNativePlatform } from "../lib/native/capacitor";
import { FORMER_PRO_PRICE } from "../lib/pricing";
import {
  freeTrialBegun,
  freeTrialEndingSoon,
  markTrialBannerDismissed,
  readTrialBannerDismissed,
  type TrialEnding,
  trialEndingBodyKey,
  trialEndingSoon,
  trialEndMoment,
  trialNoticeId,
} from "../lib/trial-ending";
import { MODEL_HREF } from "../lib/usage-person";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import { useWorkModels } from "./ai-model-card";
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
    trialEndingSoon(user?.subscription, now) ??
    freeTrialEndingSoon(user?.proTrialEndsAt, now) ??
    freeTrialBegun(user?.proTrialEndsAt, now);
  const noticeId = ending && trialNoticeId(ending);
  if (!userId || !ending || !noticeId || dismissedFor === undefined || dismissedFor === noticeId) {
    return null;
  }

  const time = trialEndMoment(ending.endsAt, locale, timeZone);
  const dismiss = () => {
    markTrialBannerDismissed(userId, noticeId);
    setDismissedFor(noticeId);
  };

  return (
    <section
      aria-labelledby={titleId}
      className={`rounded-card border border-state-info-line bg-state-info-bg p-4 ${className}`}
    >
      <h2 id={titleId} className="text-role-body font-semibold text-ink">
        {trialNoticeTitle(ending, time, t)}
      </h2>
      <p className="mt-1 text-role-meta text-ink">
        {/* Only the former price had a trial at Paddle, so a trial that renews is charged it. */}
        {t(trialEndingBodyKey(ending, isNativePlatform()), { price: FORMER_PRO_PRICE })}
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/billing"
          className="focus-ring inline-flex min-h-11 items-center rounded-control text-role-label text-accent-deep underline"
        >
          {t(ending.free ? "proOffer.seePro" : "proMoment.trialEnding.manage")}
        </Link>
        {ending.begun && <ChooseModelLink />}
        <Button variant="ghost" size="lg" onClick={dismiss}>
          {t("common.dismiss")}
        </Button>
      </div>
    </section>
  );
}

/** Pro opens every model, so its beginning is the moment to choose one. Nobody has to. */
function ChooseModelLink() {
  const { t } = useT();
  const { view } = useWorkModels();
  if (!view) return null;
  return (
    <Link
      href={MODEL_HREF}
      className="focus-ring inline-flex min-h-11 items-center rounded-control text-role-label text-accent-deep underline"
    >
      {t("workModels.choose")}
    </Link>
  );
}

function trialNoticeTitle(
  ending: TrialEnding,
  time: string | null,
  t: ReturnType<typeof useT>["t"],
): string {
  const event = ending.begun ? "proMoment.trialBegun" : "proMoment.trialEnding";
  return time ? t(`${event}.title`, { time }) : t(`${event}.titleNoTime`);
}
