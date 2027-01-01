"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AiModelCard } from "../../../../components/ai-model-card";
import { AiShareCard } from "../../../../components/ai-share-card";
import { PaddleLoader } from "../../../../components/paddle-loader";
import { PAGE_SHELL } from "../../../../components/page-shell";
import { ProWebPrice } from "../../../../components/pro-price";
import { CardSkeleton } from "../../../../components/skeleton";
import {
  SubscriptionManager,
  SubscriptionStatusLine,
} from "../../../../components/subscription-manager";
import { useToast } from "../../../../components/toast";
import Button from "../../../../components/ui/button";
import { apiFetch } from "../../../../lib/api";
import { useAuth } from "../../../../lib/auth";
import { BILLING_PLANS, FREE_OWN_MAIL_KEY } from "../../../../lib/billing-plans";
import { openBillingPortal } from "../../../../lib/billing-portal";
import {
  checkoutConfirmationLine,
  checkoutReturnUrl,
  isCheckoutReturn,
  pollCheckoutStatus,
  withoutCheckoutMarker,
} from "../../../../lib/checkout-return";
import { useT } from "../../../../lib/i18n";
import { isNativePlatform } from "../../../../lib/native/capacitor";
import { PRO_PRICE_WEB } from "../../../../lib/pricing";
import { queryKeys } from "../../../../lib/query-keys";
import {
  PLAN_ACTION_LABEL_KEYS,
  type PlanAction,
  planAction,
  toSubscriptionState,
} from "../../../../lib/subscription";
import { trialEndDay, trialEndMoment } from "../../../../lib/trial-ending";
import { MODEL_ANCHOR } from "../../../../lib/usage-person";
import { useAiShare } from "../../../../lib/use-ai-share";
import { useBillingReturn } from "../../../../lib/use-billing-return";
import { useProCheckout } from "../../../../lib/use-pro-checkout";
import { useDisplayTimeZone } from "../../../../lib/use-time-zone";
import { PLAN_BILLING_ANCHOR, PLAN_USAGE_ANCHOR } from "../../sections";
import { PlanAnswers, PlanCards, TrialLine } from "./plans-v2";

/** The plan as the cards below call it. */
function planName(
  { plan, planName }: BillingStatus,
  /** A seat in a company: `plan` is only the account's own. */
  seat: boolean,
  t: (key: string) => string,
): string {
  if (seat || plan === "TEAM" || plan === "ENTERPRISE") return t("billing.plan.enterprise.name");
  if (plan === "FREE") return t("billing.plan.free.name");
  return planName;
}

interface BillingStatus {
  plan: string;
  planName: string;
  // The API also sends counts of messages and tokens, and limits nobody enforces:
  // none of it says anything to a person, so the page leaves it out.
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
  /** Free includes sending your own mail. Undefined (older API) = no. */
  freeOwnSend?: boolean;
  /** True when the in-app cancel route can act (Paddle subscription on file). */
  canCancelInApp?: boolean;
  /** The plans of 31 Dec 2026 are open to the user (./plans-v2.tsx); the rest is theirs. */
  plansV2?: boolean;
  planExtras?: string[];
  proTrialEndsAt?: string | null;
  maxCheckoutAvailable?: boolean;
  maxPriceCents?: number | null;
  canChangePlan?: boolean;
}

/**
 * After a completed checkout (`?checkout=done`): pending while polling for the
 * webhook-applied subscription, confirmed once it is there, slow when the
 * ~30 s schedule ran out first. The trial button stays hidden in all three.
 */
type CheckoutConfirm = "idle" | "pending" | "confirmed" | "slow";

/** Round to cents; sub-cent spend reads "< $0.01" instead of a noisy $0.0001. */
function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.01) return "< $0.01";
  return `$${amount.toFixed(2)}`;
}

interface BillingViewProps {
  /**
   * Inside Settings → Plan & usage (SHELL_V3): no page frame, the heading is
   * an h2 under the section's h1, and "detailed usage" jumps to the usage
   * block on the same page. False is the standalone `/billing` page.
   */
  embedded?: boolean;
}

/**
 * The plan and billing screen. Rendered by `/billing` (SHELL_V3 off) and by
 * Settings → Plan & usage (SHELL_V3 on, where `/billing` redirects); the
 * caller provides AuthGuard.
 */
export function BillingView({ embedded = false }: BillingViewProps) {
  return (
    <>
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
        <BillingContent embedded={embedded} />
      </Suspense>
    </>
  );
}

function BillingContent({ embedded }: { embedded: boolean }) {
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [portalBusy, setPortalBusy] = useState(false);
  const { toast } = useToast();
  const { t, locale } = useT();
  const { refreshUser, user } = useAuth();
  const queryClient = useQueryClient();
  // The bar below says it in one share while the weekly limit is on for the
  // user; tokens and cost next to it would be a second, different measure.
  const aiShare = useAiShare();
  const plainUsage = !aiShare.share && !aiShare.loading;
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

  // Back from a checkout or portal the system browser had (Tauri shell);
  // AuthProvider rereads the user. A checkout return is the poll's to read.
  useBillingReturn(() => {
    if (!checkoutReturn) void loadStatus();
  });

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
      if (!confirmed) return;
      await refreshUser();
      // The week and the models of the new plan, not what was read before it.
      await queryClient.invalidateQueries({ queryKey: queryKeys.billing.all });
    });
  }, [queryClient, refreshUser, toast, t]);

  useEffect(() => {
    if (!checkoutReturn) return;
    const stripped = withoutCheckoutMarker(window.location.href);
    if (stripped) window.history.replaceState(null, "", stripped);
    confirmCheckout();
    return () => cancelPoll.current?.();
  }, [checkoutReturn, confirmCheckout]);

  // A stale page: show the subscription, or the new price, instead.
  const checkout = useProCheckout(() => void loadStatus());
  const timeZone = useDisplayTimeZone();
  const freeUntil = status?.proTrialEndsAt
    ? trialEndMoment(status.proTrialEndsAt, locale, timeZone)
    : null;
  const freeUntilDay = status?.proTrialEndsAt
    ? trialEndDay(status.proTrialEndsAt, locale, timeZone)
    : null;

  async function openPortal() {
    if (portalBusy) return;
    setPortalBusy(true);
    const outcome = await openBillingPortal();
    if (outcome === "navigating") return;
    if (outcome === "external") toast(t("billing.external.portalOpened"), "info");
    if (outcome === "unsafe") toast(t("billing.error.unsafeRedirect"), "error");
    if (outcome === "failed") toast(t("billing.error.portalFailed"), "error");
    setPortalBusy(false);
  }

  // What the Pro card offers, from the subscription — not from `plan`, which
  // the webhook sets to FREE for a past_due or paused subscription.
  const action: PlanAction | null = status ? planAction(toSubscriptionState(status)) : null;
  const newPlans = (status ?? user)?.plansV2 === true;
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
    <div className={billingFrameClass(embedded)}>
      {newPlans && embedded ? (
        <div id={PLAN_BILLING_ANCHOR} className="scroll-mt-6" />
      ) : (
        <BillingHeader embedded={embedded} newPlans={newPlans} />
      )}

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
                : "border-hairline-control bg-hover text-ink-2"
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
        <div
          className={`mb-6 rounded-card border border-hairline bg-surface-panel p-5 ${newPlans ? "max-w-[45rem]" : "panel-elevated"}`}
        >
          {/* Identity on the left, actions on the right. The renewal line
              sits under the plan name because it is a fact ABOUT the plan,
              not a caption for the buttons — floated up next to them it read
              as an orphan. The month-to-date cost moved down to the usage
              grid, where the other spend numbers live. */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="text-role-caption font-semibold uppercase tracking-wider text-ink-3 [:lang(ko)_&]:tracking-wide">
                {t("billing.currentPlan")}
              </p>
              <p className="mt-1 text-role-title text-ink">
                {freeUntilDay
                  ? t("billing.trialPlan", { date: freeUntilDay })
                  : planName(status, aiShare.person?.who === "seat", t)}
              </p>
              <SubscriptionStatusLine state={toSubscriptionState(status)} />
              {!aiShare.person && <TrialLine endsAt={status.proTrialEndsAt ?? null} />}
            </div>
            {/* Portal + in-app cancel. Renders nothing inside the native app
                (App Store anti-steering 3.1.1) and nothing for an account
                with no billing record — the gate lives in the component. */}
            <SubscriptionManager state={toSubscriptionState(status)} onChanged={loadStatus} />
          </div>

          {!newPlans && (
            <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-role-body text-ink-2">
              {plainUsage && status.estimatedCost > 0 && (
                <span className="tabular-nums">
                  {t("billing.aboutCostThisMonth", { amount: formatUsd(status.estimatedCost) })}
                </span>
              )}
              <DetailedUsageLink embedded={embedded} />
            </div>
          )}
          {newPlans && (
            <div id={PLAN_USAGE_ANCHOR} className="mt-5 scroll-mt-6 border-t border-hairline pt-5">
              {aiShare.share && <AiShareCard share={aiShare.share} person={aiShare.person} />}
              {aiShare.failed && (
                <p className="flex flex-wrap items-center gap-x-3 text-role-body text-ink-2">
                  {t("usagePerson.failed")}
                  <Button variant="secondary" className="min-h-11" onClick={aiShare.retry}>
                    {t("today.retry")}
                  </Button>
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {status && (newPlans || freeUntil || status.plan !== "FREE") && (
        <div id={MODEL_ANCHOR} className="mb-8 max-w-[45rem] scroll-mt-6 empty:hidden">
          <AiModelCard open={confirm === "confirmed"} />
        </div>
      )}

      {newPlans && status && action && (
        <PlanCards
          standing={{
            own: status.plan,
            onTrial: Boolean(status.proTrialEndsAt),
            action,
            canChangePlan: status.canChangePlan === true,
            proOnSale: status.webCheckoutAvailable !== false,
            maxOnSale: status.maxCheckoutAvailable === true,
            native: isNativePlatform(),
          }}
          extras={status.planExtras ?? []}
          trialEndsAt={status.proTrialEndsAt ?? null}
          maxPriceCents={status.maxPriceCents ?? null}
          waiting={awaitingCheckout}
          opening={checkout.busy ? checkout.busyLabel : null}
          onBuy={(plan, shownCents) => void checkout.start(plan, shownCents)}
          onPortal={() => void openPortal()}
          onChanged={async () => {
            await loadStatus();
            await refreshUser();
            await queryClient.invalidateQueries({ queryKey: queryKeys.billing.all });
          }}
        />
      )}
      {newPlans && (
        <PlanAnswers
          embedded={embedded}
          native={isNativePlatform()}
          maxOnSale={status?.maxCheckoutAvailable === true}
        />
      )}
      {!newPlans && (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {BILLING_PLANS.map((plan) => {
              // In the free days of Pro neither card is "the" plan: Pro says until when.
              const isCurrent = !freeUntil && status?.plan === plan.key;
              return (
                <div
                  key={plan.key}
                  className={`panel-elevated flex flex-col rounded-card border bg-surface-panel p-6 ${
                    isCurrent
                      ? "border-accent/70"
                      : plan.key === "PRO"
                        ? "border-accent/45 ring-1 ring-accent/15"
                        : "border-hairline"
                  }`}
                >
                  {plan.key === "PRO" && (
                    <span className="mb-2 self-start rounded-full bg-accent-solid px-2 py-0.5 text-role-caption font-semibold uppercase text-accent-solid-ink">
                      {t("billing.recommended")}
                    </span>
                  )}
                  <p className="mb-1 text-role-head text-ink">{t(plan.nameKey)}</p>
                  <p className="mb-1 text-role-title text-ink tabular-nums">
                    {plan.priceKey ? (
                      t(plan.priceKey)
                    ) : plan.key === "PRO" ? (
                      <ProWebPrice />
                    ) : (
                      plan.price
                    )}
                    <span className="text-role-body text-ink-2">
                      {plan.periodKey ? t(plan.periodKey) : ""}
                    </span>
                  </p>
                  {plan.limitKey && (
                    <p className="mb-1 text-role-body text-ink-2">{t(plan.limitKey)}</p>
                  )}
                  {plan.key === "PRO" && freeUntil ? (
                    <p className="mb-4 text-role-caption font-medium text-state-ok-ink">
                      {t("billing.trial.note", { time: freeUntil })}
                    </p>
                  ) : (
                    <div className="mb-4" />
                  )}

                  <ul className="mb-6 flex-1 space-y-2">
                    {(plan.key === "FREE" && status?.freeOwnSend
                      ? [...plan.featureKeys, FREE_OWN_MAIL_KEY]
                      : plan.featureKeys
                    ).map((fKey) => (
                      <li key={fKey} className="flex items-start gap-2 text-role-body text-ink-2">
                        <span aria-hidden="true" className="mt-0.5 text-state-ok-ink">
                          ✓
                        </span>
                        {t(fKey)}
                      </li>
                    ))}
                  </ul>

                  {isCurrent ? (
                    <div className="rounded-control border border-accent/45 bg-accent/8 py-2 text-center text-role-body font-medium text-accent-deeper">
                      {t("billing.currentPlan")}
                    </div>
                  ) : plan.key === "FREE" ? (
                    // Non-current FREE card: render a neutral pill (not an empty div)
                    // so every plan card keeps the same footer height and alignment.
                    <div className="rounded-control border border-hairline-control bg-hover py-2 text-center text-role-body font-medium text-ink-2">
                      {t("billing.includedWithEveryPlan")}
                    </div>
                  ) : plan.key === "ENTERPRISE" ? (
                    <a
                      href="mailto:k0820086@gmail.com"
                      className="ease-strong block rounded-control border border-hairline-control bg-surface-panel/70 py-2.5 text-center text-role-label text-ink-2 shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] focus-ring min-h-11"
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
                    <Button variant="secondary" disabled>
                      {t("billing.subscriptionComingSoon")}
                    </Button>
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
                    <Button
                      variant="primary"
                      disabled={checkout.busy}
                      onClick={() => void checkout.start()}
                    >
                      {checkout.busy ? checkout.busyLabel : t(PLAN_ACTION_LABEL_KEYS.startTrial)}
                    </Button>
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

          <PlanDetails
            embedded={embedded}
            freeOwnSend={status?.freeOwnSend === true}
            onTrial={freeUntil !== null}
          />
        </>
      )}
    </div>
  );
}

/** The page frame on /billing; a block with room below it inside Settings. */
function billingFrameClass(embedded: boolean): string {
  return embedded ? "mb-10" : PAGE_SHELL;
}

/** h1 on /billing; under Settings it is an h2 below the section heading. */
function BillingHeader({ embedded, newPlans }: { embedded: boolean; newPlans: boolean }) {
  const { t } = useT();
  return (
    <header className={embedded ? "mb-6" : "mb-8"}>
      {embedded ? (
        <h2 id={PLAN_BILLING_ANCHOR} className="scroll-mt-6 text-role-head text-ink">
          {t("billing.title")}
        </h2>
      ) : (
        <h1 className="text-role-page text-ink">{t("billing.title")}</h1>
      )}
      <p className="mt-2 max-w-3xl text-role-body text-ink-2">
        {t(newPlans ? "plans.subtitle" : "billing.subtitle")}
      </p>
    </header>
  );
}

const USAGE_LINK_CLASS =
  "focus-ring inline-flex min-h-11 items-center rounded font-medium text-accent-deeper hover:underline";

/** To /usage on its own page; to the usage block below inside Settings. */
function DetailedUsageLink({ embedded }: { embedded: boolean }) {
  const { t } = useT();
  return embedded ? (
    <a href={`#${PLAN_USAGE_ANCHOR}`} className={USAGE_LINK_CLASS}>
      {t("billing.viewDetailedUsage")}
    </a>
  ) : (
    <Link href="/usage" className={USAGE_LINK_CLASS}>
      {t("billing.viewDetailedUsage")}
    </Link>
  );
}

/**
 * Factual plan/trial explanations under the cards. Copy rules: measured
 * claims only, numbers must match the Paddle price configuration and the
 * plan cards (lib/billing-plans.ts) — no marketing language. Keys resolve via t() in
 * PlanDetails; the answers interpolate PRO_PRICE_WEB as {price}.
 */
const PLAN_FAQ = [
  { qKey: "billing.faq.charge.q", aKey: "billing.faq.charge.a" },
  { qKey: "billing.faq.freeVsPro.q", aKey: "billing.faq.freeVsPro.a" },
  { qKey: "billing.faq.enterprise.q", aKey: "billing.faq.enterprise.a" },
  { qKey: "billing.faq.manage.q", aKey: "billing.faq.manage.a" },
  { qKey: "billing.faq.paymentMethods.q", aKey: "billing.faq.paymentMethods.a" },
];

/** Only while the free days of Pro run. */
const TRIAL_FAQ = { qKey: "billing.faq.trialEnd.q", aKey: "billing.faq.trialEnd.a" };

function PlanDetails({
  embedded,
  freeOwnSend,
  onTrial,
}: {
  embedded: boolean;
  freeOwnSend: boolean;
  onTrial: boolean;
}) {
  const { t } = useT();
  // One level under the billing heading: h2 on /billing, h3 in Settings.
  const Heading = embedded ? "h3" : "h2";
  return (
    <section className="mt-10" aria-labelledby="plan-details-heading">
      <Heading id="plan-details-heading" className="mb-4 text-role-head text-ink">
        {t("billing.planDetailsHeading")}
      </Heading>
      <dl className="space-y-4">
        {(onTrial ? [TRIAL_FAQ, ...PLAN_FAQ] : PLAN_FAQ).map((item) => (
          <div
            key={item.qKey}
            className="panel-elevated rounded-card border border-hairline bg-surface-panel p-5"
          >
            <dt className="text-role-body font-semibold text-ink">{t(item.qKey)}</dt>
            <dd className="mt-1.5 text-role-body leading-relaxed text-ink-2">
              {t(item.aKey, { price: PRO_PRICE_WEB })}
              {freeOwnSend && item.aKey === "billing.faq.freeVsPro.a" && (
                <> {t("billing.faq.freeVsPro.ownMail")}</>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
