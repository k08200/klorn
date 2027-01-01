import crypto from "node:crypto";
import type { PlanExtra } from "@klorn/contract";
import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { nextWeekStart } from "../billing/ai-week.js";
import {
  applyPlanChange,
  CHANGE_REFUSALS,
  type ChangeablePlan,
  canChangePlan,
  planChange,
  previewPlanChange,
} from "../billing/change-plan.js";
import { type FreeAllowance, readFreeAllowance } from "../billing/cost-guard.js";
import { extraUsageCheckoutUrl, extraUsageOnSaleTo } from "../billing/extra-usage.js";
import { maxPriceCents } from "../billing/max-price.js";
import {
  cancelPaddleSubscription,
  createPaddleCheckout,
  createPaddlePortalUrl,
  isPaddleConfigured,
  undoPaddleCancellation,
} from "../billing/paddle.js";
import { mayUseOwnKey, modelsOnKlornAi, onNewFree } from "../billing/plan-policy.js";
import { PLAN_PRICES, planPriceId } from "../billing/plan-prices.js";
import { runningTrialEnd } from "../billing/pro-trial.js";
import { getUserUsage } from "../billing/quota-limiter.js";
import {
  getEffectivePlan,
  isEntitled,
  isWebCheckoutAvailable,
  PAID_PLANS,
  PLAN_FEATURES,
  PLANS,
  stripe,
} from "../billing/stripe.js";
import { verifyAnthropicKey } from "../billing/verify-provider-key.js";
import { tastesThisWeek } from "../billing/weekly-taste.js";
import {
  billCompareOpenTo,
  checkoutTrialDays,
  couponKeepOpenTo,
  featureOpenTo,
  freeOwnSendOpenTo,
  MOBILE_PURCHASES_FLAGS,
  mailAutoTidyOpenTo,
  plansV2OpenTo,
} from "../config.js";
import { encryptOptional } from "../crypto-tokens.js";
import { db, prisma } from "../db.js";
import {
  CURATED_MODEL_IDS,
  CURATED_MODELS,
  isCuratedModel,
  modelRequiresPro,
} from "../llm/model-catalog.js";
import { MODEL, PINNED_MODELS } from "../llm/openai.js";
import { FRESH_OWN_KEY, forgetOwnKeyTrouble, ownKeyStateOf } from "../llm/own-key-status.js";
import {
  aiModelChoiceOpenTo,
  RECOMMENDED,
  readWorkModelChoice,
  WORK_KINDS,
  type WorkModelChoice,
  workModelView,
} from "../llm/work-models.js";
import {
  effectivePlan,
  effectivePlanOrOwn,
  seatCoversPersonalPlan,
} from "../org/effective-tier.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";

/** At most one Sentry event per this window for a failing allowance read. */
const ALLOWANCE_CAPTURE_EVERY_MS = 60_000;
let lastAllowanceCaptureAt = 0;

/**
 * A Free user's daily AI allowance for GET /status (paid-launch B1), or null.
 * Display only: a failed ledger read shows no allowance instead of failing
 * the billing page. Every failure is logged; Sentry gets one event a minute,
 * because the status is read on page views and an outage would flood it.
 */
async function freeAllowanceOrNull(userId: string): Promise<FreeAllowance | null> {
  try {
    return await readFreeAllowance(userId);
  } catch (err) {
    logDbFailure("[BILLING] daily AI allowance read failed", err, { ids: { userId } });
    const now = Date.now();
    if (now - lastAllowanceCaptureAt >= ALLOWANCE_CAPTURE_EVERY_MS) {
      lastAllowanceCaptureAt = now;
      captureDbFailure("[BILLING] daily AI allowance read failed", err, {
        tags: { scope: "billing.status.ai_allowance" },
        extra: { userId },
      });
    }
    return null;
  }
}

function keyHash(apiKey: string | null | undefined): string | null {
  if (!apiKey) return null;
  return crypto.createHash("sha256").update(apiKey).digest("hex").slice(0, 12);
}

/**
 * Mirror a completed provider action into our row.
 *
 * The provider call already succeeded when this runs, so a DB failure must NOT
 * surface as "cancellation failed" — that would push the user to retry an
 * action that is already done. Report the divergence for a human instead and
 * let the confirming webhook reconcile the row.
 */
async function persistOrReportDrift(
  userId: string,
  data:
    | { subscriptionCancelAt: Date | null; subscriptionRenewsAt: Date | null }
    | { plan: ChangeablePlan },
): Promise<void> {
  try {
    await prisma.user.update({ where: { id: userId }, data });
  } catch (err) {
    logDbFailure("[BILLING] provider action applied but local write failed", err, {
      level: "error",
      ids: { userId },
    });
    captureDbFailure("[BILLING] provider action applied but local write failed", err, {
      tags: { scope: "billing.subscription.persist_drift" },
      extra: { userId, ...data },
    });
  }
}

/**
 * Provider statuses of a subscription that still exists and can be recovered
 * or managed: buying another would double-charge. Only `canceled` (terminal —
 * the webhook clears the id) or no subscription at all allows a new checkout.
 */
const OPEN_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due", "paused"]);

/**
 * Whether a new checkout would duplicate an existing subscription. Best
 * effort between checkout and webhook: until Paddle's first event lands there
 * is no row to see, so two checkouts opened in that window both proceed (the
 * web hides the trial button while it confirms a checkout).
 */
export function hasOpenSubscription(user: {
  plan: string;
  paddleSubscriptionId: string | null;
  subscriptionStatus: string | null;
}): boolean {
  // A paid plan is paid for somewhere: a Paddle subscription, the app store
  // (RevenueCat), a legacy Stripe subscription, or a comp / Enterprise
  // agreement. None of them has anything to buy here: a web checkout would be a
  // second charge. The web shows Manage for these (lib/subscription.ts
  // planAction), and Pro to Max goes through /change-plan.
  if (PAID_PLANS.has(user.plan)) return true;
  return Boolean(
    user.paddleSubscriptionId &&
      user.subscriptionStatus &&
      OPEN_SUBSCRIPTION_STATUSES.has(user.subscriptionStatus),
  );
}

/** The card lines whose feature is switched on for the user: nothing off is ever offered. */
function planExtras(userId: string): PlanExtra[] {
  const extras: PlanExtra[] = [];
  if (couponKeepOpenTo(userId)) extras.push("coupons");
  if (mailAutoTidyOpenTo(userId)) extras.push("auto_tidy");
  if (billCompareOpenTo(userId)) extras.push("bills");
  return extras;
}

/** Max can be bought: the new plans are open to the user and it has a price at the provider. */
function maxOnSaleTo(userId: string): boolean {
  if (!plansV2OpenTo(userId)) return false;
  return isPaddleConfigured() ? planPriceId("max") !== null : Boolean(stripe && PLANS.MAX.priceId);
}

const WORK_MODEL_USER = {
  id: true,
  plan: true,
  role: true,
  chatModel: true,
  aiModels: true,
  anthropicApiKey: true,
} as const;
const WORK_MODEL_FIELDS = ["all", ...WORK_KINDS] as const;
const workModelSchema = {
  type: "object",
  additionalProperties: false,
  required: WORK_MODEL_FIELDS,
  properties: {
    all: { enum: [null, ...CURATED_MODEL_IDS] },
    ...Object.fromEntries(
      WORK_KINDS.map((kind) => [kind, { enum: [null, RECOMMENDED, ...CURATED_MODEL_IDS] }]),
    ),
  },
};

/** The models the user may pick: the plan's, or with an own key every one (billing/plan-policy.ts). */
async function modelChoiceOf(user: {
  id: string;
  plan: string;
  role: string;
  anthropicApiKey: string | null;
}): Promise<{
  entitled: boolean;
  mayUseKey: boolean;
  onOwnKey: boolean;
  allowed: readonly string[];
}> {
  const plan = await effectivePlan({ id: user.id, plan: user.plan });
  const holder = { userId: user.id, plan, role: user.role };
  const mayUseKey = mayUseOwnKey(holder);
  const onOwnKey = Boolean(user.anthropicApiKey) && mayUseKey;
  return {
    mayUseKey,
    onOwnKey,
    entitled: isEntitled(plan, user.role),
    allowed: onOwnKey ? CURATED_MODEL_IDS : modelsOnKlornAi(holder),
  };
}

/** No checkout now: page, server and price disagree, or Paddle failed. Nothing is charged. */
function checkoutNotReady(
  reply: FastifyReply,
  err?: unknown,
  what?: { userId: string; item: string },
) {
  if (what) {
    logDbFailure("[BILLING] checkout refused", err, { ids: { userId: what.userId } });
    captureDbFailure("[BILLING] checkout refused", err, {
      tags: { scope: "billing.checkout.paddle" },
      extra: what,
    });
  }
  return reply.code(503).send({
    error: "The checkout is being updated. Please reload the page in a few minutes.",
    code: "CHECKOUT_NOT_READY",
  });
}

export async function billingRoutes(app: FastifyInstance) {
  // All billing routes require authentication
  app.addHook("preHandler", requireAuth);
  // POST /api/billing/checkout — Create Stripe checkout session
  app.post(
    "/checkout",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      // The plan the checkout asks for. effective-tier: not a gate
      const { plan, priceCents } = request.body as {
        plan: "PRO" | "MAX";
        /** What the buyer was shown, in cents. */
        priceCents?: unknown;
      };

      // PRO and, once it is on sale, MAX. Legacy TEAM subscriptions keep working
      // via webhook/status routes but cannot be purchased from the UI.
      if (plan !== "PRO" && !(plan === "MAX" && maxOnSaleTo(userId))) {
        return reply.code(400).send({ error: "Invalid plan" });
      }

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) return reply.code(404).send({ error: "User not found" });

      // One subscription per account. A second checkout opens a second Paddle
      // subscription: a double charge, and the webhook then overwrites
      // paddleSubscriptionId so the first becomes an orphan no in-app cancel
      // can reach. past_due and paused count — that subscription needs a new
      // card or a resume in the portal, not a new trial. Checked before either
      // provider path.
      if (hasOpenSubscription(user)) {
        return reply.code(409).send({
          error: "This account already has a subscription. Manage it from Billing.",
          code: "ALREADY_SUBSCRIBED",
        });
      }

      // Paddle (merchant of record) is the web provider when configured; the
      // Stripe path below stays as the alternative for a future entity. Both
      // return the same { url } contract the web client expects.
      //
      // The pages, this server and the price id change one after the other. Until
      // all three agree nobody can buy: a page that quotes another price than
      // this server (or an older one, which names none and promised free days)
      // is asked to try again in a few minutes, and so is a buyer whose price at
      // Paddle is archived or charges something else.
      if (isPaddleConfigured()) {
        if (plan === "MAX") {
          // Never charge another amount than the page showed: a page left open
          // over the change of the Max price is told the new one instead.
          const cents = await maxPriceCents({ fresh: true });
          if (cents === null) return checkoutNotReady(reply);
          if (cents !== priceCents) {
            return reply.code(409).send({
              error: "The price has changed. Look at it again before you buy.",
              code: "PRICE_CHANGED",
            });
          }
        } else if (priceCents !== PLAN_PRICES.pro.cents) {
          return checkoutNotReady(reply);
        }
        try {
          const sell = plan === "MAX" ? "max" : "pro";
          const url = await createPaddleCheckout({ userId, email: user.email, sell });
          return { url, priceCents };
        } catch (err) {
          return checkoutNotReady(reply, err, { userId, item: plan });
        }
      }

      const planConfig = PLANS[plan];
      if (!planConfig?.priceId) {
        return reply.code(400).send({ error: "Invalid plan" });
      }

      // Anti trial-farming: a user who deletes their account loses their stripeId,
      // so a re-registration would otherwise mint a fresh Stripe customer and a
      // fresh free trial. Reuse the existing customer for this email so Stripe's
      // one-trial-per-customer guarantee survives delete + re-register.
      let customerId = user.stripeId || undefined;
      if (!customerId) {
        try {
          const existing = await stripe.customers.list({ email: user.email, limit: 1 });
          customerId = existing.data[0]?.id;
        } catch (err) {
          // The fallback below mints a fresh customer + trial, so a flaky lookup
          // here is a trial-farming hole — surface it (don't swallow) per the
          // never-swallow rule. NOTE: email sub-addressing (you+1@) still creates
          // a distinct customer and bypasses this guard; that needs Stripe Radar /
          // address canonicalization (product control), not just code.
          logDbFailure("[BILLING] customer lookup by email failed", err, { ids: { userId } });
          captureDbFailure("[BILLING] customer lookup by email failed", err, {
            tags: { scope: "billing.checkout.customer_lookup" },
          });
        }
      }

      const trialDays = checkoutTrialDays(userId);
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        customer_email: customerId ? undefined : user.email,
        customer: customerId,
        line_items: [{ price: planConfig.priceId, quantity: 1 }],
        // Card-required free trial: Stripe collects the card now, charges nothing
        // until day TRIAL_DAYS, then auto-converts (none with PRO_TRIAL_ENABLED). The card requirement (and one
        // trial per customer) is what makes this the high-conversion model and
        // blocks re-signup trial farming on web.
        subscription_data: trialDays > 0 ? { trial_period_days: trialDays } : undefined,
        success_url: `${process.env.WEB_URL || "http://localhost:8001"}/billing?success=true`,
        cancel_url: `${process.env.WEB_URL || "http://localhost:8001"}/billing?canceled=true`,
        metadata: { userId, plan },
      });

      return { url: session.url };
    },
  );

  // POST /api/billing/extra-usage — the checkout for extra AI usage, once
  // (billing/extra-usage.ts). The webhook credits it when Paddle has the money.
  app.post(
    "/extra-usage",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const user = await prisma.user.findUnique({
        where: { id: getUserId(request) },
        select: { id: true, email: true, plan: true },
      });
      if (!user) return reply.code(404).send({ error: "User not found" });
      // Sold on top of a plan the account pays for itself. effective-tier: own plan
      if (!extraUsageOnSaleTo(user.id, user.plan)) {
        return reply
          .code(409)
          .send({ error: "Extra usage is not on sale for this account.", code: "NOT_ON_SALE" });
      }
      try {
        return { url: await extraUsageCheckoutUrl(user) };
      } catch (err) {
        return checkoutNotReady(reply, err, { userId: user.id, item: "extra" });
      }
    },
  );

  // POST /api/billing/change-plan — Pro to Max or back, on the subscription the
  // account already has (billing/change-plan.ts). With { preview: true } nothing
  // changes: the answer says what is due now and what each month costs then.
  app.post(
    "/change-plan",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["plan"],
          properties: {
            plan: { type: "string", enum: ["PRO", "MAX"] },
            preview: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      // The plan to change to. effective-tier: not a gate
      const { plan, preview } = request.body as { plan: ChangeablePlan; preview?: boolean };
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, paddleSubscriptionId: true },
      });
      if (!user) return reply.code(404).send({ error: "User not found" });
      const change = await planChange(user, plan);
      if (typeof change === "string") {
        return reply.code(409).send({ error: CHANGE_REFUSALS[change], code: change });
      }
      if (preview) return previewPlanChange(change);

      const now = await applyPlanChange(change);
      // Paddle has changed it. The webhook says the same in a moment; writing it
      // here spares the user a page that still shows the old plan.
      if (now) await persistOrReportDrift(userId, { plan: now });
      return { plan: now ?? plan };
    },
  );

  // POST /api/billing/portal — customer portal (manage/cancel). Paddle when
  // the user subscribed via Paddle; Stripe otherwise.
  app.post("/portal", async (request, reply) => {
    const userId = getUserId(request);

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (user?.paddleCustomerId && isPaddleConfigured()) {
      const url = await createPaddlePortalUrl(user.paddleCustomerId);
      return { url };
    }
    if (!user?.stripeId) {
      return reply.code(400).send({ error: "No billing account" });
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: user.stripeId,
      return_url: `${process.env.WEB_URL || "http://localhost:8001"}/billing`,
    });

    return { url: session.url };
  });

  // POST /api/billing/cancel — schedule the Paddle subscription to end at the
  // period boundary. Never immediate: the refund policy promises access until
  // the end of the period already paid for, and a canceled trial must simply
  // never be charged. Stripe subscribers cancel via the portal instead.
  app.post(
    "/cancel",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) return reply.code(404).send({ error: "User not found" });
      if (!isPaddleConfigured() || !user.paddleSubscriptionId) {
        return reply.code(400).send({ error: "No cancellable subscription" });
      }

      // Already scheduled (double-click, or a retry after a flaky response):
      // report the existing date instead of asking Paddle to cancel twice.
      if (user.subscriptionCancelAt) {
        return { cancelAt: user.subscriptionCancelAt.toISOString() };
      }

      const { effectiveAt } = await cancelPaddleSubscription(user.paddleSubscriptionId);
      // Persist immediately so the UI reflects the pending cancel without
      // waiting for the subscription.updated webhook (which re-confirms it).
      const cancelAt = effectiveAt ? new Date(effectiveAt) : null;
      await persistOrReportDrift(userId, {
        subscriptionCancelAt: cancelAt,
        subscriptionRenewsAt: null,
      });
      return { cancelAt: cancelAt ? cancelAt.toISOString() : null };
    },
  );

  // POST /api/billing/cancel/undo — remove a scheduled cancellation ("keep my
  // subscription"). Billing resumes on the original schedule; the follow-up
  // subscription.updated webhook restores the renewal date.
  app.post(
    "/cancel/undo",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) return reply.code(404).send({ error: "User not found" });
      if (!isPaddleConfigured() || !user.paddleSubscriptionId || !user.subscriptionCancelAt) {
        return reply.code(400).send({ error: "No scheduled cancellation" });
      }

      const { renewsAt } = await undoPaddleCancellation(user.paddleSubscriptionId);
      await persistOrReportDrift(userId, {
        subscriptionCancelAt: null,
        subscriptionRenewsAt: renewsAt ? new Date(renewsAt) : null,
      });
      return { resumed: true, renewsAt };
    },
  );

  // GET /api/billing/status — Get user's billing status
  app.get("/status", async (request, reply) => {
    const userId = getUserId(request);

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return reply.code(404).send({ error: "User not found" });

    // A Klorn Teams seat counts (org/effective-tier.ts); no query while
    // TEAMS_ENABLED is closed to the user. Display only, so a failed seat
    // lookup shows the own plan instead of failing the page.
    const plan = await effectivePlanOrOwn({ id: userId, plan: user.plan });
    const planConfig = getEffectivePlan(plan, user.role);

    // Count user messages and tokens this billing period (current calendar month)
    const now = new Date();
    const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
    // effective-tier: resolved
    const newFree = onNewFree({ userId, plan, role: user.role });
    const [messageCount, tokenAgg, aiAllowance, tastes] = await Promise.all([
      prisma.message.count({
        where: {
          conversation: { userId },
          role: "USER",
          createdAt: { gte: periodStart },
        },
      }),
      db.tokenUsage.aggregate({
        where: { userId, createdAt: { gte: periodStart } },
        _sum: { totalTokens: true, estimatedCost: true },
      }),
      // Only a Free user has a Free allowance: no ledger read for anyone else.
      // effective-tier: resolved
      isEntitled(plan, user.role) ? null : freeAllowanceOrNull(userId),
      // The weekly tastes of Free under the new plans; null for everyone else.
      newFree ? tastesThisWeek(userId) : null,
    ]);

    return {
      plan: user.plan,
      planName: planConfig.name,
      messageLimit: planConfig.messageLimit,
      messageCount,
      tokenLimit: planConfig.tokenLimit,
      tokenUsage: tokenAgg._sum.totalTokens || 0,
      estimatedCost: Math.round((tokenAgg._sum.estimatedCost || 0) * 10000) / 10000,
      stripeId: user.stripeId,
      // Paddle subscribers have no stripeId — the web needs to know a portal
      // exists for them too (billing-page Manage button, Paddle launch 2026-07-20).
      hasPaddleCustomer: Boolean(user.paddleCustomerId),
      webCheckoutAvailable: isWebCheckoutAvailable(),
      maxCheckoutAvailable: maxOnSaleTo(userId),
      // What Max costs at the provider now; null = not known (billing/max-price.ts).
      maxPriceCents: maxOnSaleTo(userId) ? await maxPriceCents() : null,
      canChangePlan: canChangePlan(user),
      // Whether the phone app may offer Pro through the store (off = it shows
      // the plan only, even in a build that carries the RevenueCat keys).
      mobilePurchasesOpen: featureOpenTo(userId, MOBILE_PURCHASES_FLAGS),
      // Live subscription detail for the billing page: provider status,
      // renewal date, pending-cancel date, and whether the in-app cancel
      // route can act (Paddle-only — Stripe cancels live in its portal).
      subscriptionStatus: user.subscriptionStatus,
      renewsAt: user.subscriptionRenewsAt?.toISOString() ?? null,
      cancelAt: user.subscriptionCancelAt?.toISOString() ?? null,
      canCancelInApp: isPaddleConfigured() && Boolean(user.paddleSubscriptionId),
      // A team seat already covers this personal plan while it still renews:
      // the page says so next to the personal cancel. Klorn never cancels it.
      teamSeatCoversPersonalPlan: seatCoversPersonalPlan(user.plan, plan, user),
      // The trial checkout grants, so in-app offers quote it instead of a
      // hard-coded number.
      trialDays: checkoutTrialDays(userId),
      // The trial of Pro without a card, while it runs (billing/pro-trial.ts).
      proTrialEndsAt: (plan === "PRO" && runningTrialEnd(user)?.toISOString()) || null,
      // Today's free AI allowance, for a user on the FREE cap only (null for
      // Pro, a Teams seat, or the paywall off). billing/cost-guard.ts.
      aiAllowance,
      // Whether Free includes sending your own mail: a line on the Free plan card.
      freeOwnSend: freeOwnSendOpenTo(userId),
      // The plans of 31 Dec 2026 are open to the user: the plan screen shows them.
      plansV2: plansV2OpenTo(userId),
      planExtras: planExtras(userId),
      tastes,
      tastesResetAt: tastes ? nextWeekStart(now).toISOString() : null,
    };
  });

  // GET /api/billing/features — Get features available for user's plan
  app.get("/features", async (request, reply) => {
    const userId = getUserId(request);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return reply.code(404).send({ error: "User not found" });

    // A Klorn Teams seat counts (org/effective-tier.ts). Display only.
    const plan = await effectivePlanOrOwn({ id: userId, plan: user.plan });
    const features = PLAN_FEATURES[plan];
    const featureList = features ? Array.from(features) : [];

    return {
      plan: user.plan,
      features: featureList,
    };
  });

  // GET /api/billing/models — Report the active LLM model + BYOK key status.
  // Klorn auto-selects the model now; this endpoint exists so the Settings
  // page can show which model is in use and whether the user has BYOK keys
  // attached.
  app.get("/models", async (request, reply) => {
    const userId = getUserId(request);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return reply.code(404).send({ error: "User not found" });

    const usage = getUserUsage(userId);

    return {
      plan: user.plan,
      activeModel: MODEL,
      availableModels: CURATED_MODELS,
      // What this user may pick, under the new plans; absent, `requiresPro` decides.
      ...(plansV2OpenTo(userId) ? { allowedModels: (await modelChoiceOf(user)).allowed } : {}),
      selectedModel: isCuratedModel(user.chatModel) ? user.chatModel : null,
      hasAnthropicApiKey: !!user.anthropicApiKey,
      hasGeminiApiKey: !!user.geminiApiKey,
      // Whether the stored key works; null = nothing to say (own-key-status.ts).
      ownKey: ownKeyStateOf(user),
      usage: {
        rpmUsed: usage.rpmUsed,
        rpmCap: usage.rpmCap,
        dailyUsed: usage.dailyUsed,
        dailyCap: usage.dailyCap,
        dailyResetAt: usage.dailyResetAt.toISOString(),
      },
    };
  });

  // GET /api/billing/work-models — the model per kind of AI work, and what may be
  // picked (llm/work-models.ts). Null while the choice is not open to the user.
  app.get("/work-models", async (request, reply) => {
    const userId = getUserId(request);
    if (!aiModelChoiceOpenTo(userId)) return { workModels: null };
    const user = await prisma.user.findUnique({ where: { id: userId }, select: WORK_MODEL_USER });
    if (!user) return reply.code(404).send({ error: "User not found" });
    const choice = readWorkModelChoice(user.aiModels, user.chatModel);
    const { entitled, allowed, onOwnKey } = await modelChoiceOf(user);
    return {
      workModels: { ...workModelView(choice, PINNED_MODELS, entitled, allowed), ownKey: onOwnKey },
    };
  });

  // PUT /api/billing/work-models — the whole choice at once, as the screen shows it.
  app.put<{ Body: WorkModelChoice }>(
    "/work-models",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: { body: workModelSchema },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      if (!aiModelChoiceOpenTo(userId)) return reply.code(404).send({ error: "Not available" });
      const user = await prisma.user.findUnique({ where: { id: userId }, select: WORK_MODEL_USER });
      if (!user) return reply.code(404).send({ error: "User not found" });
      const { entitled, allowed, onOwnKey } = await modelChoiceOf(user);
      const choice = request.body;
      const stored = readWorkModelChoice(user.aiModels, user.chatModel);
      // A pick kept from a former plan may stay stored (it is not run); only a
      // new one is refused.
      const refused = WORK_MODEL_FIELDS.some(
        (field) =>
          modelRequiresPro(choice[field]) &&
          !allowed.includes(choice[field] ?? "") &&
          choice[field] !== stored[field],
      );
      if (refused) {
        return reply.code(403).send({
          error: "This model requires an active subscription",
          code: "ENTITLEMENT_REQUIRED",
        });
      }
      await prisma.user.update({
        where: { id: userId },
        data: { aiModels: { ...choice } },
        select: { id: true },
      });
      return {
        workModels: {
          ...workModelView(choice, PINNED_MODELS, entitled, allowed),
          ownKey: onOwnKey,
        },
      };
    },
  );

  // PATCH /api/billing/models — BYOK key updates + the user's chat/assistant
  // model choice (curated catalog; Sonnet/Opus need an entitled plan).
  app.patch(
    "/models",
    {
      // Each key save makes one outbound verification call; cap the route so
      // it can't be driven as a key-testing loop from Klorn's egress IP.
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      // Bound + shape the body: a BYOK key is short, so cap it (an unbounded
      // string would bloat the row and get re-read+decrypted on every hot-path
      // call). additionalProperties:false rejects anything unexpected.
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            chatModel: { type: "string", maxLength: 256 },
            // Single-key policy (2026-07-16 outage): one BYOK slot, and since
            // the Claude-only switch (2026-11-01) it is an Anthropic key — the
            // provider every pinned surface runs on. New geminiApiKey writes
            // are rejected by this schema (additionalProperties:false);
            // clearGeminiApiKey stays so legacy users can remove a stored one.
            clearGeminiApiKey: { type: "boolean" },
            clearAnthropicApiKey: { type: "boolean" },
            anthropicApiKey: { type: ["string", "null"], maxLength: 512 },
          },
        },
      },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const { chatModel, anthropicApiKey, clearAnthropicApiKey, clearGeminiApiKey } =
        request.body as {
          chatModel?: string;
          anthropicApiKey?: string | null;
          clearAnthropicApiKey?: boolean;
          clearGeminiApiKey?: boolean;
        };

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) return reply.code(404).send({ error: "User not found" });

      // BYOK is a subscriber-only feature: don't even STORE a key for a
      // non-entitled user (the read path ignores it anyway, but storing it is
      // misleading + unnecessary PII). Clearing keys stays allowed so a
      // downgraded user can remove theirs. The chat model follows the LOCKED
      // tiers: Free talks in Haiku, so Sonnet/Opus need an entitled plan too
      // (llm-credentials.ts ignores a Pro pick stored before).
      const isSettingKey = typeof anthropicApiKey === "string" && anthropicApiKey.trim().length > 0;
      const isPickingProModel = modelRequiresPro(chatModel);
      const { allowed, mayUseKey } = await modelChoiceOf(user);
      // A key saved in the same request already brings its models.
      const outsidePlan =
        isPickingProModel && !(isSettingKey && mayUseKey) && !allowed.includes(chatModel ?? "");
      if ((isSettingKey && !mayUseKey) || outsidePlan) {
        return reply.code(403).send({
          error:
            isSettingKey && !mayUseKey
              ? "BYOK requires an active subscription"
              : "This model requires an active subscription",
          code: "ENTITLEMENT_REQUIRED",
        });
      }

      // Verify a NEW key upstream before storing it. A definitively-rejected
      // key stored silently is exactly how the 2026-07-16 outage started —
      // every later chain walk failed on it with zero signal to the user.
      if (isSettingKey && anthropicApiKey) {
        const verdict = await verifyAnthropicKey(anthropicApiKey.trim());
        if (verdict === "malformed") {
          return reply.code(400).send({
            error: "That doesn't look like an Anthropic API key — it starts with sk-ant-.",
          });
        }
        if (verdict === "invalid") {
          return reply.code(400).send({
            error:
              "That Anthropic key was rejected by the provider — check it at platform.claude.com/settings/keys and try again.",
          });
        }
        // "unreachable" falls through: never block a save on provider noise.
      }

      const updateData: {
        chatModel?: string;
        geminiApiKey?: string | null;
        anthropicApiKey?: string | null;
      } = {};

      if (typeof chatModel === "string") {
        if (!isCuratedModel(chatModel)) {
          return reply.code(400).send({ error: "Unsupported model" });
        }
        // No key requirement: the choice applies to the chat/assistant surface;
        // without a BYOK key it runs on the shared providers under the daily
        // cost cap. A Pro model was refused above for a non-entitled user.
        updateData.chatModel = chatModel;
      }

      if (typeof anthropicApiKey === "string") {
        const trimmed = anthropicApiKey.trim();
        updateData.anthropicApiKey = trimmed ? encryptOptional(trimmed) : null;
      } else if (clearAnthropicApiKey) {
        updateData.anthropicApiKey = null;
      }

      // Legacy Gemini slot: clear-only (single-key policy — see the schema note).
      if (clearGeminiApiKey) {
        updateData.geminiApiKey = null;
      }

      if (Object.keys(updateData).length === 0) {
        return reply.code(400).send({ error: "No key setting specified" });
      }

      const keyChanged = "anthropicApiKey" in updateData || "geminiApiKey" in updateData;
      await prisma.user.update({
        where: { id: userId },
        data: { ...updateData, ...(keyChanged ? FRESH_OWN_KEY : {}), updatedAt: new Date() },
      });
      if (keyChanged) forgetOwnKeyTrouble(userId);

      return {
        success: true,
        hasAnthropicApiKey:
          updateData.anthropicApiKey !== undefined
            ? !!updateData.anthropicApiKey
            : !!user.anthropicApiKey,
        hasGeminiApiKey:
          updateData.geminiApiKey !== undefined ? !!updateData.geminiApiKey : !!user.geminiApiKey,
      };
    },
  );
}
