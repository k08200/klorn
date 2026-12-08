"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import AuthGuard from "../../components/auth-guard";
import { PaddleLoader } from "../../components/paddle-loader";
import { PAGE_SHELL } from "../../components/page-shell";
import { CardSkeleton } from "../../components/skeleton";
import { SubscriptionManager, SubscriptionStatusLine } from "../../components/subscription-manager";
import { useToast } from "../../components/toast";
import Button from "../../components/ui/button";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { openBillingPortal } from "../../lib/billing-portal";
import { isSafeBillingRedirect } from "../../lib/billing-redirect";
import {
  checkoutConfirmationLine,
  checkoutReturnUrl,
  isCheckoutReturn,
  pollCheckoutStatus,
  withoutCheckoutMarker,
} from "../../lib/checkout-return";
import { isAlreadySubscribedRefusal } from "../../lib/entitlement";
import { useT } from "../../lib/i18n";
import { isNativePlatform } from "../../lib/native/capacitor";
import { PRO_PRICE_WEB } from "../../lib/pricing";
import {
  PLAN_ACTION_LABEL_KEYS,
  type PlanAction,
  planAction,
  toSubscriptionState,
} from "../../lib/subscription";

interface BillingStatus {
  plan: string;
  planName: string;
  // The API also sends messageLimit / tokenLimit. Nothing enforces them (the
  // real bound is the daily AI allowance, api billing/cost-guard.ts), so the
  // page shows what was used and no limit.
  messageCount: number;
  tokenUsage: number;
  estimatedCost: number;
  stripeId: string | null;
  /** True when the account has a Paddle customer record (manageable via portal). */
  hasPaddleCustomer?: boolean;
  // Whether the web (Stripe) checkout can complete server-side. When false
  // the upgrade button shows a disabled state instead of firing a checkout
  // that 400s. Undefined (older API) = assume available.
  webCheckoutAvailable?: boolean;
  /** Provider status: active | trialing | past_due | paused | canceled. */
  subscriptionStatus?: string | null;
  /** ISO date of the next automatic charge; null while a cancel is scheduled. */
  renewsAt?: string | null;
  /** ISO date access ends when a cancellation is scheduled. */
  cancelAt?: string | null;
  /** True when the in-app cancel route can act (Paddle subscription on file). */
  canCancelInApp?: boolean;
}

/**
 * After a completed checkout (`?checkout=done`): pending while polling for the
 * webhook-applied subscription, confirmed once it is there, slow when the
 * ~30 s schedule ran out first. The trial button stays hidden in all three.
 */
type CheckoutConfirm = "idle" | "pending" | "confirmed" | "slow";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return String(n);
}

/** Round to cents; sub-cent spend reads "< $0.01" instead of a noisy $0.0001. */
function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.01) return "< $0.01";
  return `$${amount.toFixed(2)}`;
}

interface PlanDef {
  key: "FREE" | "PRO" | "ENTERPRISE";
  nameKey: string;
  /** Literal price string (e.g. "$0", PRO_PRICE_WEB) — null when priceKey is a translated label instead ("Custom"). */
  price: string | null;
  priceKey: string | null;
  periodKey: string | null;
  /** null = no limit line (Enterprise: the daily AI allowance applies there too). */
  limitKey: string | null;
  trialNoteKey: string | null;
  featureKeys: string[];
}

// Translation keys only — actual strings resolve at render time via t(),
// since this is a module-level constant outside the component (hooks rule).
const PLANS: PlanDef[] = [
  {
    key: "FREE",
    nameKey: "billing.plan.free.name",
    price: "$0",
    priceKey: null,
    periodKey: null,
    limitKey: "billing.plan.free.limit",
    trialNoteKey: null,
    // What FREE keeps with the paywall on (api billing/stripe.ts FREE_TASTER).
    featureKeys: [
      "billing.plan.free.feature.oneAccount",
      "billing.plan.free.feature.briefings",
      "billing.plan.free.feature.mailCalendar",
      "billing.plan.free.feature.tasksMemory",
    ],
  },
  {
    key: "PRO",
    nameKey: "billing.plan.pro.name",
    // Single source of truth — see lib/pricing.ts. This card is web-only.
    price: PRO_PRICE_WEB,
    priceKey: null,
    periodKey: "billing.plan.pro.period",
    // Trial length is configured on the Paddle price (founder decision,
    // 2026-08-13) — keep this line in sync with the Paddle dashboard.
    trialNoteKey: "billing.plan.pro.trialNote",
    limitKey: "billing.plan.pro.limit",
    // Only what Pro adds over FREE (api billing/stripe.ts PLAN_FEATURES.PRO
    // minus FREE_TASTER; BYOK is isEntitled-gated). The higher daily AI
    // allowance is the limit line above.
    featureKeys: [
      "billing.plan.pro.feature.everythingFree",
      "billing.plan.pro.feature.sendMail",
      "billing.plan.pro.feature.calendarWrites",
      "billing.plan.pro.feature.moreAccounts",
      "billing.plan.pro.feature.autoReply",
      "billing.plan.pro.feature.integrations",
      "billing.plan.pro.feature.byok",
    ],
  },
  {
    key: "ENTERPRISE",
    nameKey: "billing.plan.enterprise.name",
    price: null,
    priceKey: "billing.plan.enterprise.price",
    periodKey: null,
    limitKey: null,
    trialNoteKey: null,
    // Model choice (Opus included) is open to every plan (api routes/billing.ts).
    featureKeys: [
      "billing.plan.enterprise.feature.everythingPro",
      "billing.plan.enterprise.feature.onPrem",
      "billing.plan.enterprise.feature.sla",
      "billing.plan.enterprise.feature.customIntegrations",
    ],
  },
];

export default function BillingPage() {
  return (
    <AuthGuard>
      {/* Paddle.js must live on this page: it detects the _ptxn param on the
          default-payment-link URL and opens the checkout overlay. A completed
          checkout navigates to the same page WITHOUT that param, which both
          refetches the webhook-granted plan and stops Paddle.js from reopening
          the finished transaction. replace(), not assign(), so Back can't land
          the customer on the _ptxn url again. */}
      <PaddleLoader
        onCheckoutCompleted={() => {
          window.location.replace(checkoutReturnUrl(window.location.href));
        }}
      />
      <Suspense>
        <BillingContent />
      </Suspense>
    </AuthGuard>
  );
}

function BillingContent() {
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [portalBusy, setPortalBusy] = useState(false);
  const { toast } = useToast();
  const { t, locale } = useT();
  const { refreshUser } = useAuth();
  // Read once: the marker is stripped from the url right after, so a reload or
  // a shared link does not restart the confirmation for someone who did not
  // just pay.
  const [checkoutReturn] = useState(() => isCheckoutReturn(searchParams));
  const [confirm, setConfirm] = useState<CheckoutConfirm>(checkoutReturn ? "pending" : "idle");
  const cancelPoll = useRef<(() => void) | null>(null);

  const success = searchParams.get("success");
  const canceled = searchParams.get("canceled");

  const loadStatus = useCallback(
    () =>
      apiFetch<BillingStatus>("/api/billing/status")
        .then(setStatus)
        .catch(() => toast(t("billing.error.loadStatus"), "error"))
        .finally(() => setLoading(false)),
    [toast, t],
  );

  useEffect(() => {
    // After a checkout the poll below owns the status: two independent reads
    // racing could put a pre-webhook answer over a confirmed one.
    if (checkoutReturn) return;
    void loadStatus();
  }, [checkoutReturn, loadStatus]);

  // The Pro grant arrives by webhook, which can land after this page loads.
  // Poll until the subscription shows up, then refresh the signed-in user so
  // Settings, BYOK and every Pro gate see it without a reload.
  const confirmCheckout = useCallback(() => {
    cancelPoll.current?.();
    let cancelled = false;
    cancelPoll.current = () => {
      cancelled = true;
    };
    setConfirm("pending");
    void pollCheckoutStatus(() => apiFetch<BillingStatus>("/api/billing/status"), {
      isCancelled: () => cancelled,
      onStatus: (latest) => {
        setStatus(latest);
        setLoading(false);
      },
    }).then(async ({ confirmed, status: latest }) => {
      if (cancelled) return;
      if (!latest) {
        setLoading(false);
        toast(t("billing.error.loadStatus"), "error");
      }
      setConfirm(confirmed ? "confirmed" : "slow");
      if (confirmed) await refreshUser();
    });
  }, [refreshUser, toast, t]);

  useEffect(() => {
    if (!checkoutReturn) return;
    const stripped = withoutCheckoutMarker(window.location.href);
    if (stripped) window.history.replaceState(null, "", stripped);
    confirmCheckout();
    return () => cancelPoll.current?.();
  }, [checkoutReturn, confirmCheckout]);

  /** Refuse any redirect target that is not us or a payment provider. */
  function safeRedirect(url: string) {
    if (isSafeBillingRedirect(url, window.location.origin)) {
      window.location.href = url;
    } else {
      toast(t("billing.error.unsafeRedirect"), "error");
    }
  }

  async function handleUpgrade(plan: "PRO") {
    try {
      const { url } = await apiFetch<{ url: string }>("/api/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ plan }),
      });
      if (url) safeRedirect(url);
    } catch (err) {
      if (isAlreadySubscribedRefusal(err)) {
        // This page was showing a stale state: show the subscription instead.
        toast(t("billing.error.alreadySubscribed"), "info");
        void loadStatus();
        return;
      }
      toast(t("billing.error.checkoutFailed"), "error");
    }
  }

  async function openPortal() {
    if (portalBusy) return;
    setPortalBusy(true);
    const outcome = await openBillingPortal();
    if (outcome === "navigating") return;
    if (outcome === "unsafe") toast(t("billing.error.unsafeRedirect"), "error");
    if (outcome === "failed") toast(t("billing.error.portalFailed"), "error");
    setPortalBusy(false);
  }

  // What the Pro card offers, from the subscription — not from `plan`, which
  // the webhook sets to FREE for a past_due or paused subscription.
  const action: PlanAction | null = status ? planAction(toSubscriptionState(status)) : null;
  const hasPortal = Boolean(status?.stripeId || status?.hasPaddleCustomer);
  const awaitingCheckout = confirm === "pending" || confirm === "slow";
  const confirmedLine =
    confirm === "confirmed" && status ? checkoutConfirmationLine(status, locale) : null;
  const confirmMessage =
    confirm === "pending"
      ? t("billing.checkout.confirming")
      : confirm === "slow"
        ? t("billing.checkout.slow")
        : confirmedLine
          ? t(confirmedLine.key, confirmedLine.date ? { date: confirmedLine.date } : undefined)
          : "";

  return (
    <div className={PAGE_SHELL}>
      <header className="mb-8">
        <h1 className="text-role-page text-ink">{t("billing.title")}</h1>
        <p className="mt-2 max-w-3xl text-role-body text-ink-mid">{t("billing.subtitle")}</p>
      </header>

      {success && (
        <div className="mb-6 rounded-control border border-state-ok-line bg-state-ok-bg p-4 text-role-body text-state-ok-ink">
          {t("billing.subscriptionActive")}
        </div>
      )}
      {/* The status text is the live region, mounted with the page so each
          change is announced; the button stays outside it. */}
      {checkoutReturn && (
        <div
          className={`mb-6 flex flex-wrap items-center justify-between gap-3 rounded-control border p-4 text-role-body ${
            confirm === "confirmed"
              ? "border-state-ok-line bg-state-ok-bg text-state-ok-ink"
              : confirm === "slow"
                ? "border-state-warn-line bg-state-warn-bg text-state-warn-ink"
                : "border-line bg-surface-raised text-ink-mid"
          }`}
        >
          <p role="status">{confirmMessage}</p>
          {confirm === "slow" && (
            <Button variant="secondary" onClick={confirmCheckout}>
              {t("billing.checkout.checkAgain")}
            </Button>
          )}
        </div>
      )}
      {canceled && (
        <div className="mb-6 rounded-control border border-state-warn-line bg-state-warn-bg p-4 text-role-body text-state-warn-ink">
          {t("billing.checkoutCanceled")}
        </div>
      )}

      {loading && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {["s1", "s2", "s3"].map((sk) => (
            <CardSkeleton key={sk} />
          ))}
        </div>
      )}

      {!loading && status && (
        <div className="panel-elevated mb-8 rounded-card border border-line/70 bg-surface-panel p-5">
          {/* Identity on the left, actions on the right. The renewal line
              sits under the plan name because it is a fact ABOUT the plan,
              not a caption for the buttons — floated up next to them it read
              as an orphan. The month-to-date cost moved down to the usage
              grid, where the other spend numbers live. */}
          <div className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="text-role-caption font-medium uppercase tracking-[0.18em] text-ink-mid">
                {t("billing.currentPlan")}
              </p>
              <p className="mt-1 text-role-title text-ink">{status.planName}</p>
              <SubscriptionStatusLine state={toSubscriptionState(status)} />
            </div>
            {/* Portal + in-app cancel. Renders nothing inside the native app
                (App Store anti-steering 3.1.1) and nothing for an account
                with no billing record — the gate lives in the component. */}
            <SubscriptionManager state={toSubscriptionState(status)} onChanged={loadStatus} />
          </div>

          {/* Usage so far this month, with no limit: the plan's monthly
              decision/token figures were never enforced. What does bound AI
              use is the daily allowance (api billing/cost-guard.ts), which no
              endpoint reports yet. */}
          <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-role-body text-ink-mid">
            <span>
              {t("billing.decisions")}{" "}
              <span className="font-medium text-ink tabular-nums">
                {status.messageCount.toLocaleString()}
              </span>
            </span>
            <span>
              {t("billing.tokens")}{" "}
              <span className="font-medium text-ink tabular-nums">
                {formatTokens(status.tokenUsage)}
              </span>
            </span>
            {status.estimatedCost > 0 && (
              <span className="tabular-nums">
                {t("billing.aboutCostThisMonth", { amount: formatUsd(status.estimatedCost) })}
              </span>
            )}
            <Link
              href="/usage"
              className="focus-ring inline-flex min-h-11 items-center rounded font-medium text-accent-deeper hover:underline"
            >
              {t("billing.viewDetailedUsage")}
            </Link>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {PLANS.map((plan) => {
          const isCurrent = status?.plan === plan.key;
          return (
            <div
              key={plan.key}
              className={`panel-elevated flex flex-col rounded-card border bg-surface-panel p-6 ${
                isCurrent
                  ? "border-accent-muted/70"
                  : plan.key === "PRO"
                    ? "border-accent-light/45 ring-1 ring-accent-light/15"
                    : "border-line/70"
              }`}
            >
              {plan.key === "PRO" && (
                <span className="mb-2 self-start rounded-full bg-accent-solid px-2 py-0.5 text-role-caption font-semibold uppercase text-accent-solid-ink">
                  {t("billing.recommended")}
                </span>
              )}
              <p className="mb-1 text-role-head text-ink">{t(plan.nameKey)}</p>
              <p className="mb-1 text-role-title text-ink tabular-nums">
                {plan.priceKey ? t(plan.priceKey) : plan.price}
                <span className="text-role-body text-ink-mid">
                  {plan.periodKey ? t(plan.periodKey) : ""}
                </span>
              </p>
              {plan.limitKey && (
                <p className="mb-1 text-role-body text-ink-mid">{t(plan.limitKey)}</p>
              )}
              {plan.trialNoteKey ? (
                <p className="mb-4 text-role-caption font-medium text-state-ok-ink">
                  {t(plan.trialNoteKey)}
                </p>
              ) : (
                <div className="mb-4" />
              )}

              <ul className="mb-6 flex-1 space-y-2">
                {plan.featureKeys.map((fKey) => (
                  <li key={fKey} className="flex items-start gap-2 text-role-body text-ink-mid">
                    <span aria-hidden="true" className="mt-0.5 text-state-ok-ink">
                      ✓
                    </span>
                    {t(fKey)}
                  </li>
                ))}
              </ul>

              {isCurrent ? (
                <div className="rounded-control border border-accent-muted/45 bg-accent/8 py-2 text-center text-role-body font-medium text-accent-deeper">
                  {t("billing.currentPlan")}
                </div>
              ) : plan.key === "FREE" ? (
                // Non-current FREE card: render a neutral pill (not an empty div)
                // so every plan card keeps the same footer height and alignment.
                <div className="rounded-control border border-line bg-surface-raised py-2 text-center text-role-body font-medium text-ink-mid">
                  {t("billing.includedWithEveryPlan")}
                </div>
              ) : plan.key === "ENTERPRISE" ? (
                <a
                  href="mailto:k0820086@gmail.com"
                  className="ease-strong block rounded-control border border-line bg-surface-panel/70 py-2.5 text-center text-role-label text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] focus-ring min-h-11"
                >
                  {t("billing.contactSales")}
                </a>
              ) : isNativePlatform() ? (
                // iOS app: no Stripe checkout (anti-steering). The IAP purchase
                // button takes this slot at launch.
                <div aria-hidden="true" />
              ) : status?.webCheckoutAvailable === false ? (
                // Stripe not configured server-side (native-IAP-only launch) —
                // a live button here would fire a checkout that 400s.
                <button
                  type="button"
                  disabled
                  className="rounded-control border border-line bg-surface-hover py-2.5 text-role-label font-semibold text-ink-dim min-h-11"
                >
                  {t("billing.subscriptionComingSoon")}
                </button>
              ) : awaitingCheckout ? (
                // Just paid: never a second trial button while the webhook is
                // on its way (it would open a second subscription).
                <Button variant="primary" disabled>
                  {t("billing.checkout.confirming")}
                </Button>
              ) : action === null ? (
                // Status not loaded yet: the subscriber may be past_due, so no
                // trial button until we know. Same height keeps the card still.
                <div aria-hidden="true" className="min-h-11" />
              ) : action === "startTrial" ? (
                <button
                  type="button"
                  onClick={() => handleUpgrade(plan.key as "PRO")}
                  className="glow-primary ease-strong focus-ring min-h-11 rounded-control bg-accent-solid py-2.5 text-role-label font-semibold text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97]"
                >
                  {t(PLAN_ACTION_LABEL_KEYS.startTrial)}
                </button>
              ) : hasPortal ? (
                <Button variant="primary" onClick={openPortal} disabled={portalBusy}>
                  {t(PLAN_ACTION_LABEL_KEYS[action])}
                </Button>
              ) : (
                <div aria-hidden="true" />
              )}
            </div>
          );
        })}
      </div>

      <PlanDetails />
    </div>
  );
}

/**
 * Factual plan/trial explanations under the cards. Copy rules: measured
 * claims only, numbers must match the Paddle price configuration and the
 * PLANS array above — no marketing language. Keys resolve via t() in
 * PlanDetails; the trial answer interpolates PRO_PRICE_WEB as {price}.
 */
const PLAN_FAQ = [
  { qKey: "billing.faq.trial.q", aKey: "billing.faq.trial.a" },
  { qKey: "billing.faq.freeVsPro.q", aKey: "billing.faq.freeVsPro.a" },
  { qKey: "billing.faq.enterprise.q", aKey: "billing.faq.enterprise.a" },
  { qKey: "billing.faq.manage.q", aKey: "billing.faq.manage.a" },
  { qKey: "billing.faq.paymentMethods.q", aKey: "billing.faq.paymentMethods.a" },
];

function PlanDetails() {
  const { t } = useT();
  return (
    <section className="mt-10" aria-labelledby="plan-details-heading">
      <h2 id="plan-details-heading" className="mb-4 text-role-head text-ink">
        {t("billing.planDetailsHeading")}
      </h2>
      <dl className="space-y-4">
        {PLAN_FAQ.map((item) => (
          <div
            key={item.qKey}
            className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-5"
          >
            <dt className="text-role-body font-semibold text-ink">{t(item.qKey)}</dt>
            <dd className="mt-1.5 text-role-body leading-relaxed text-ink-mid">
              {t(item.aKey, { price: PRO_PRICE_WEB })}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
