"use client";

import Link from "next/link";
import { useState } from "react";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { isNativePlatform } from "../lib/native/capacitor";
import { iapAvailable, restoreNativePurchases, startNativePurchase } from "../lib/native/iap";
import { proPrice } from "../lib/pricing";
import { PRO_VALUE_PROPS } from "../lib/pro-value-props";
import { planAction, subscriptionStatusLine, useSubscriptionState } from "../lib/subscription";
import { trialEndMoment } from "../lib/trial-ending";
import { useBillingReturn } from "../lib/use-billing-return";
import { useProCheckout } from "../lib/use-pro-checkout";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import { ProWebPrice } from "./pro-price";
import { SubscriptionManager, SubscriptionStatusLine } from "./subscription-manager";
import { useToast } from "./toast";

const PRO_PLANS = new Set(["PRO", "MAX", "TEAM", "ENTERPRISE"]);

// What Pro adds, as the pricing page words it — never a Free feature
// (sorting, the reasons, push) sold as Pro (lib/pro-value-props.ts).
const VALUE_PROPS = PRO_VALUE_PROPS.map((p) => p.key);

// The in-app path to subscribe / manage a subscription. On the web it uses
// Stripe (checkout + portal); in the native app it uses RevenueCat IAP (Apple
// anti-steering — no web link). Lives in Settings so users can reach billing
// without waiting for the forced paywall.
export function SubscriptionSection() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { t, locale } = useT();
  const native = isNativePlatform();
  const [loading, setLoading] = useState(false);
  // Provider state for the manager below. The hook runs before the early
  // return so hook order stays stable; it skips the fetch for signed-out and
  // native sessions, which have nothing to manage here.
  const {
    state: subscription,
    loaded: subscriptionLoaded,
    reload: reloadSubscription,
  } = useSubscriptionState(Boolean(user) && !native);
  // Back from a checkout or portal the system browser had (Tauri shell).
  useBillingReturn(() => void reloadSubscription());
  const checkout = useProCheckout(() => void reloadSubscription());
  const timeZone = useDisplayTimeZone();

  if (!user) return null;
  const isPro = PRO_PLANS.has(user.plan) || user.role === "ADMIN";
  // On the web the subscription decides, not the plan: the webhook moves a
  // past_due or paused subscriber to FREE, and the trial upsell was the wrong
  // answer for them (a second subscription instead of a new card).
  const action = planAction({
    subscriptionStatus: subscription.subscriptionStatus,
    plan: user.plan,
  });
  const showSubscription = isPro || (!native && action !== "startTrial");
  // Web checkout is live only when the server has Stripe fully configured;
  // undefined (older API) is treated as available (deploy-skew safe).
  const webCheckoutReady = user.webCheckoutAvailable !== false;
  const price = proPrice(native);
  const freeUntil = user.proTrialEndsAt
    ? trialEndMoment(user.proTrialEndsAt, locale, timeZone)
    : null;

  const startAppPurchase = async () => {
    if (loading) return;
    setLoading(true);
    const outcome = await startNativePurchase(user.id);
    if (outcome === "purchased") {
      window.location.reload();
      return;
    }
    if (outcome === "cancelled") {
      setLoading(false);
      return;
    }
    toast(
      outcome === "unavailable"
        ? t("subscription.toast.unavailable")
        : t("subscription.toast.purchaseFailed"),
      "error",
    );
    setLoading(false);
  };

  const restore = async () => {
    if (loading) return;
    setLoading(true);
    const ok = await restoreNativePurchases(user.id);
    if (ok) {
      window.location.reload();
      return;
    }
    toast(t("subscription.toast.noPurchase"), "info");
    setLoading(false);
  };

  return (
    <section className="mb-8">
      <h2 className="mb-3 text-role-caption font-semibold uppercase tracking-wider text-ink-dim">
        {t("subscription.title")}
      </h2>
      <div className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-5">
        {showSubscription ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-role-head text-ink">
                Klorn {t(user.plan === "MAX" ? "billing.plan.max.name" : "billing.plan.pro.name")}
              </p>
              {/* The provider's own line when there is one — "Free trial ·
                  first charge on {date}", a renewal, a pending cancel or a
                  payment problem — instead of a flat "Active" for all. */}
              {!native && subscriptionStatusLine(subscription, locale) ? (
                <SubscriptionStatusLine state={subscription} />
              ) : (
                <p className="mt-0.5 text-role-caption text-ink-dim">{t("subscription.active")}</p>
              )}
            </div>
            {native ? (
              <button
                type="button"
                onClick={restore}
                disabled={loading}
                className="ease-strong min-h-10 rounded-control border border-line bg-surface-panel/70 px-4 text-role-label text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:opacity-50"
              >
                {t("subscription.restore")}
              </button>
            ) : (
              // Real provider state, not an inference from user.plan: a beta
              // grant, an ADMIN account or an IAP subscriber viewed on web has
              // no web billing record, and offering them a portal button here
              // only ever produced "No billing account".
              <SubscriptionManager state={subscription} onChanged={reloadSubscription} />
            )}
          </div>
        ) : user.plansV2 && !native ? (
          // The new plans have their own screen, with the prices and the buttons.
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-role-head text-ink">
                {t(user.proTrialEndsAt ? "billing.plan.pro.name" : "billing.plan.free.name")}
              </p>
              <p className="mt-0.5 text-role-body text-ink-2">
                {t("proOffer.priceLine", { price: proPrice(false) })}
              </p>
            </div>
            <Link
              href="/billing"
              className="focus-ring inline-flex min-h-11 items-center rounded-control border border-hairline-control px-4 text-role-label font-medium text-ink hover:bg-hover"
            >
              {t("taste.seePro")}
            </Link>
          </div>
        ) : (
          <div>
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-role-head text-ink">Klorn Pro</p>
              <p className="text-role-body text-ink-mid">
                <span className="text-role-title font-bold text-ink">
                  {native ? price : <ProWebPrice />}
                </span>
                {t("billing.plan.pro.period")}
              </p>
            </div>
            <p className="mt-1 text-role-caption text-ink-dim">
              {freeUntil
                ? t("billing.trial.note", { time: freeUntil })
                : t("proOffer.priceLine", { price })}
            </p>
            <ul className="mt-4 space-y-2">
              {VALUE_PROPS.map((prop) => (
                <li key={prop} className="flex items-start gap-2.5 text-role-body text-ink-mid">
                  <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="mt-0.5 shrink-0 text-accent-deep"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <span>{t(prop)}</span>
                </li>
              ))}
            </ul>
            {(native && !iapAvailable()) || (!native && !webCheckoutReady) ? (
              <button
                type="button"
                disabled
                className="mt-5 flex min-h-11 w-full items-center justify-center rounded-control border border-line bg-surface-hover text-role-label font-semibold text-ink-dim"
              >
                {t("billing.subscriptionComingSoon")}
              </button>
            ) : (
              <button
                type="button"
                onClick={native ? startAppPurchase : () => void checkout.start()}
                // Web: wait for the subscription state — a past_due account
                // looks FREE until it arrives.
                disabled={loading || checkout.busy || (!native && !subscriptionLoaded)}
                className="glow-primary ease-strong mt-5 flex min-h-11 w-full items-center justify-center rounded-control bg-accent-solid text-role-label font-semibold text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97] disabled:opacity-50"
              >
                {checkout.busy
                  ? checkout.busyLabel
                  : loading
                    ? t("subscription.starting")
                    : t("billing.getPro")}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
