"use client";

/**
 * The plan and alerts lines on the last onboarding step (paid-launch B6).
 *
 * PlanNote says which plan the user is on, honestly: Free and its limits with
 * the Pro price line and a quiet link, the trial with its end, or Pro. Nothing
 * when the plan cannot be told (paywall off: everyone is entitled, nobody is
 * "on Pro"). No checkout button here — the step's one action is opening Klorn.
 *
 * AlertsNote offers web push in this browser when it can be offered at all
 * (the same platform rule as the floating PushOnboardingBanner, which stays
 * off on /onboarding so the two never ask at once), and says so once it is on.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { useWorkModels } from "../../../components/ai-model-card";
import { AiModelLine } from "../../../components/ai-model-line";
import Button from "../../../components/ui/button";
import { shouldOfferPushBanner } from "../../../lib/alert-devices";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import { isNativePlatform } from "../../../lib/native/capacitor";
import { isFreeUser, proOfferLine } from "../../../lib/pro-moments";
import { captureClientError } from "../../../lib/sentry";
import {
  freeTrialBegun,
  markTrialBannerDismissed,
  trialEndMoment,
  trialNoticeId,
} from "../../../lib/trial-ending";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";
import { usePush } from "../../settings/_sections/use-push";

const QUIET_LINK =
  "focus-ring inline-flex min-h-11 items-center rounded-control text-role-label text-accent-deep underline";

export function PlanNote() {
  const { t, locale } = useT();
  const { user } = useAuth();
  const timeZone = useDisplayTimeZone();
  const free = isFreeUser(user);
  const userId = user?.id;
  const freeTrialEnd = user?.proTrialEndsAt;

  // This step says that the trial has begun, so Home does not say it again.
  useEffect(() => {
    const begun = userId ? freeTrialBegun(freeTrialEnd, new Date()) : null;
    if (userId && begun) markTrialBannerDismissed(userId, trialNoticeId(begun));
  }, [userId, freeTrialEnd]);

  if (free) {
    const line = proOfferLine(isNativePlatform());
    return (
      <div className="mt-6">
        <h2 className="text-role-head text-ink">{t("onboardingV2.finish.planTitle")}</h2>
        <p className="mt-2 text-role-body text-ink-mid">
          {t(user?.plansV2 ? "onboardingV2.finish.planFreeV2" : "onboardingV2.finish.planFree")}
        </p>
        <p className="mt-1 text-role-caption text-ink-mid">{t(line.key, line.vars)}</p>
        <Link href="/billing" className={QUIET_LINK}>
          {t("proOffer.seePro")}
        </Link>
      </div>
    );
  }

  const sub = user?.subscription;
  const trialEndsAt = sub?.status === "trialing" ? sub.trialEndsAt : freeTrialEnd;
  const trialEnd = trialEndsAt ? trialEndMoment(trialEndsAt, locale, timeZone) : null;
  const onPro = user?.plan === "PRO" || user?.effectiveTier === "PRO";
  if (!trialEnd && !onPro) return null;
  return (
    <div className="mt-6">
      <h2 className="text-role-head text-ink">{t("onboardingV2.finish.planTitle")}</h2>
      <p className="mt-2 text-role-body text-ink-mid">
        {trialEnd
          ? t("onboardingV2.finish.planTrial", { time: trialEnd })
          : t("onboardingV2.finish.planPro")}
      </p>
      <ModelStep />
    </div>
  );
}

/** Pro opens every model. The recommended one is set, so this can be passed over. */
function ModelStep() {
  const { t } = useT();
  const { view } = useWorkModels();
  if (!view) return null;
  return (
    <div className="mt-4">
      <h3 className="text-role-body font-semibold text-ink">{t("workModels.choose")}</h3>
      <p className="mt-1 text-role-body text-ink-mid [word-break:keep-all]">
        {t("workModels.chooseLater")}
      </p>
      <AiModelLine kind="chat" />
    </div>
  );
}

function webPushOfferable(): boolean {
  if (typeof window === "undefined") return false;
  if (!("Notification" in window) || !("PushManager" in window)) return false;
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    (navigator as { standalone?: boolean }).standalone === true;
  return shouldOfferPushBanner({
    userAgent: navigator.userAgent,
    standalone,
    native: isNativePlatform(),
  });
}

export function AlertsNote() {
  const { t } = useT();
  const { pushStatus, enablePush } = usePush();
  const [offerable, setOfferable] = useState(false);
  const [enabling, setEnabling] = useState(false);

  useEffect(() => {
    setOfferable(webPushOfferable());
  }, []);

  if (!offerable || (pushStatus !== "default" && pushStatus !== "granted")) return null;

  const enable = async () => {
    setEnabling(true);
    try {
      await enablePush();
    } catch (err) {
      // enablePush reports its own registration failures; this is the
      // permission request itself throwing (an old or odd browser).
      captureClientError(err, { scope: "onboarding.finish.alerts" });
    } finally {
      setEnabling(false);
    }
  };

  return (
    <div className="mt-6">
      <h2 className="text-role-head text-ink">{t("onboardingV2.finish.alertsTitle")}</h2>
      {pushStatus === "granted" ? (
        <p className="mt-2 text-role-body text-ink-mid" role="status">
          {t("onboardingV2.finish.alertsEnabled")}
        </p>
      ) : (
        <>
          <p className="mt-2 text-role-body text-ink-mid">{t("onboardingV2.finish.alertsBody")}</p>
          <Button
            variant="secondary"
            size="lg"
            className="mt-3"
            disabled={enabling}
            onClick={() => void enable()}
          >
            {t("onboardingV2.finish.alertsOn")}
          </Button>
        </>
      )}
    </div>
  );
}
