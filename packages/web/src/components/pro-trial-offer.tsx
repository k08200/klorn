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

/**
 * The Pro offer every in-app Pro moment shares (paid-launch B1, B3, B4): the
 * price and trial line, then the way to start it. On the web with checkout
 * configured that is a direct "Start N-day free trial" (the same checkout
 * /billing opens); inside the native app, or with web checkout off, it is the
 * link to /billing, where the store purchase lives (App Store 3.1.1). The
 * "See what Pro adds" link is always there, so the offer never dead-ends.
 */
export function ProOfferActions({ className = "" }: { className?: string }) {
  const { t } = useT();
  const { user } = useAuth();
  const { toast } = useToast();
  const native = isNativePlatform();
  const { trialDays } = useBillingOffer(true);
  const [starting, setStarting] = useState(false);
  const line = trialOfferLine(trialDays, native);
  const label = startTrialLabel(trialDays);
  const canStart = canStartWebTrial({ native, webCheckoutAvailable: user?.webCheckoutAvailable });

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
    const outcome = await startProCheckout();
    if (outcome === "navigating") return;
    if (outcome === "alreadySubscribed") {
      // A stale page: the subscription already exists and /billing manages it.
      toast(t("billing.error.alreadySubscribed"), "info");
      window.location.assign("/billing");
      return;
    }
    toast(
      t(
        outcome === "unsafe" ? "billing.error.unsafeRedirect" : "subscription.toast.checkoutFailed",
      ),
      "error",
    );
    setStarting(false);
  };

  return (
    <div className={className}>
      <p className="text-role-caption text-ink-mid">{t(line.key, line.vars)}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        {canStart && (
          <Button size="lg" loading={starting} onClick={() => void start()}>
            {starting ? t("proOffer.starting") : t(label.key, label.vars)}
          </Button>
        )}
        <Link
          href="/billing"
          className="focus-ring inline-flex min-h-11 items-center rounded-control text-role-label text-accent-deep underline"
        >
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
