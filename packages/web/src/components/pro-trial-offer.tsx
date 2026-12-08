"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { isNativePlatform } from "../lib/native/capacitor";
import { startProCheckout } from "../lib/pro-checkout";
import { canStartWebTrial, startTrialLabel, trialOfferLine } from "../lib/pro-moments";
import { useBillingOffer } from "../lib/use-billing-offer";
import { useToast } from "./toast";
import Button from "./ui/button";

/** Start the web checkout, with the outcome told to the user. */
function useStartTrial(): { starting: boolean; start: () => Promise<void> } {
  const { t } = useT();
  const { refreshUser } = useAuth();
  const { toast } = useToast();
  const [starting, setStarting] = useState(false);

  // Back from the checkout through the back/forward cache: the page is the
  // one left behind, still "Opening checkout…". Make the button usable again.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setStarting(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  const start = async () => {
    if (starting) return;
    setStarting(true);
    // Back from the system browser (Tauri shell): the reread /me hides this
    // offer once the subscription is there.
    const outcome = await startProCheckout({ onReturn: () => void refreshUser() });
    if (outcome === "navigating") return;
    if (outcome === "external") {
      toast(t("billing.external.checkoutOpened"), "info");
      setStarting(false);
      return;
    }
    if (outcome === "alreadySubscribed") {
      // A stale page: the subscription already exists and /billing manages it.
      toast(t("billing.error.alreadySubscribed"), "info");
      window.location.assign("/billing");
      return;
    }
    const key =
      outcome === "unsafe" ? "billing.error.unsafeRedirect" : "subscription.toast.checkoutFailed";
    toast(t(key), "error");
    setStarting(false);
  };
  return { starting, start };
}

const QUIET_ACTION =
  "focus-ring inline-flex min-h-11 items-center rounded-control text-role-label text-accent-deep underline";

/**
 * The Pro offer every in-app Pro moment shares (paid-launch B1, B3, B4): the
 * price and trial line, then the way to start it. On the web with checkout
 * configured that is a direct "Start N-day free trial" (the same checkout
 * /billing opens); inside the native app, or with web checkout off, it is the
 * link to /billing, where the store purchase lives (App Store 3.1.1). The
 * "See what Pro adds" link is always there, so the offer never dead-ends.
 *
 * `quiet` gives the trial action link weight instead of a primary button, for
 * a gate that can appear in several sections of one page (the mailbox gate in
 * Settings → Accounts): one loud button per page, not one per section.
 */
export function ProOfferActions({
  className = "",
  quiet = false,
}: {
  className?: string;
  quiet?: boolean;
}) {
  const { t } = useT();
  const { user } = useAuth();
  const native = isNativePlatform();
  const { trialDays } = useBillingOffer(true);
  const { starting, start } = useStartTrial();
  const line = trialOfferLine(trialDays, native);
  const label = startTrialLabel(trialDays);
  const canStart = canStartWebTrial({ native, webCheckoutAvailable: user?.webCheckoutAvailable });
  const startText = starting ? t("proOffer.starting") : t(label.key, label.vars);

  return (
    <div className={className}>
      <p className="text-role-caption text-ink-mid">{t(line.key, line.vars)}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        {canStart &&
          (quiet ? (
            <button
              type="button"
              className={`${QUIET_ACTION} font-semibold disabled:opacity-60`}
              disabled={starting}
              onClick={() => void start()}
            >
              {startText}
            </button>
          ) : (
            <Button size="lg" loading={starting} onClick={() => void start()}>
              {startText}
            </Button>
          ))}
        <Link href="/billing" className={QUIET_ACTION}>
          {t("proOffer.seePro")}
        </Link>
      </div>
    </div>
  );
}

/**
 * A Pro feature a Free user reached for (the reply drafter): one sentence on
 * what Pro adds, then the offer. The sentence is announced politely when it
 * appears; the actions are not part of the live region.
 */
export function ProTrialOffer({
  messageKey,
  className = "",
}: {
  messageKey: string;
  className?: string;
}) {
  const { t } = useT();
  return (
    <div
      className={`rounded-control border border-state-info-line bg-state-info-bg px-3 py-2 ${className}`}
    >
      <p role="status" className="text-role-body text-ink">
        {t(messageKey)}
      </p>
      <ProOfferActions className="mt-1" />
    </div>
  );
}
