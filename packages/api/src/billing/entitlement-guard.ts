import type { TasteKind } from "@klorn/contract";
import type { FastifyReply, FastifyRequest } from "fastify";
import { PAYWALL_ENABLED, plansV2OpenTo } from "../config.js";
import { prisma } from "../db.js";
import { effectiveTier } from "../org/effective-tier.js";
import { captureDbFailure } from "../report-db-failure.js";
import { canSendOwnMail, markFreeSender } from "./own-send.js";
import { isEntitled, isHardPaywalled } from "./stripe.js";
import { takeForRequest } from "./weekly-taste.js";

/** The 403 body for a non-entitled user; run-now reuses it so the shape never forks. */
export const ENTITLEMENT_REQUIRED_BODY = {
  error: "An active subscription is required to use this feature.",
  code: "ENTITLEMENT_REQUIRED",
} as const;

async function loadPlanRole(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<{ tier: string; role?: string } | null> {
  const userId = (request as unknown as { userId?: string }).userId;
  if (!userId) {
    reply.code(401).send({ error: "Authentication required" });
    return null;
  }
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { plan: true, role: true },
    });
    // A Klorn Teams seat counts: the tier is derived from membership at read
    // time (org/effective-tier.ts) and never written to User.plan.
    const tier = await effectiveTier({ id: userId, plan: user?.plan ?? "FREE" });
    return { tier, role: user?.role ?? undefined };
  } catch (err) {
    // Fail CLOSED (re-throw → Fastify 500): an access guard must not admit a
    // request when it can't determine entitlement. Surface it so a DB fault on
    // the guard path isn't invisible. captureDbFailure no-ops when Sentry is off.
    captureDbFailure("[entitlement-guard] plan load failed", err, {
      tags: { scope: "entitlement-guard.load-plan" },
      extra: { userId },
    });
    throw err;
  }
}

/**
 * Fastify preHandler that blocks non-entitled users from paid app features.
 *
 * Run it AFTER requireAuth (which sets request.userId). When the paywall is on,
 * a signed-in but non-entitled user (FREE / trial expired / never paid) is
 * refused with 403 — closing the gap where the only paywall enforcement was the
 * client screen, so a valid token could hit feature routes (send email, run the
 * agent, summarize) directly and bypass it.
 *
 * Pre-launch (PAYWALL_ENABLED unset) this is a zero-cost no-op: it returns
 * before any DB read, so nothing is gated and no extra query runs until launch
 * flips the flag. Entitlement granularity is binary today (all paid tiers share
 * one feature set), so isEntitled is the correct and sufficient gate; per-tool
 * planHasFeature checks remain in the agent loop for defense in depth.
 */
export async function requireEntitled(request: FastifyRequest, reply: FastifyReply) {
  if (!PAYWALL_ENABLED) return;

  const who = await loadPlanRole(request, reply);
  if (!who) return;
  if (!isEntitled(who.tier, who.role)) {
    return reply.code(403).send(ENTITLEMENT_REQUIRED_BODY);
  }
}

/**
 * requireEntitled, until the plans of 31 Dec 2026 are open to the user
 * (PLANS_V2_ENABLED): from then on Free has it too, uncounted (plan-policy.ts).
 */
export async function requirePaidUntilNewPlans(request: FastifyRequest, reply: FastifyReply) {
  const { userId } = request as unknown as { userId?: string };
  if (userId && plansV2OpenTo(userId)) return requireAppAccess(request, reply);
  return requireEntitled(request, reply);
}

/**
 * requireEntitled, but under the new plans a Free user has this many a week
 * (weekly-taste.ts). `asked`: false for a request the page made by itself, which
 * must not use one up; the route then answers with what is there already.
 */
export function requireTaste(kind: TasteKind, asked?: (request: FastifyRequest) => boolean) {
  return async function tasteGuard(request: FastifyRequest, reply: FastifyReply) {
    const { userId } = request as unknown as { userId?: string };
    if (!userId || !plansV2OpenTo(userId)) return requireEntitled(request, reply);
    const who = await loadPlanRole(request, reply);
    if (!who || isEntitled(who.tier, who.role)) return;
    if (asked && !asked(request)) {
      markUnasked(request);
      return;
    }
    if (!(await takeForRequest(request, reply, userId, kind))) return reply;
  };
}

const unasked = new WeakSet<FastifyRequest>();
function markUnasked(request: FastifyRequest): void {
  unasked.add(request);
}

/** A Free user's page asked by itself: answer with what is there, make nothing new. */
export function onlyWhatIsThere(request: FastifyRequest): boolean {
  return unasked.has(request);
}

/** `?ask=1`: the person pressed for it. */
export function askedFor(request: FastifyRequest): boolean {
  return (request.query as { ask?: unknown } | undefined)?.ask === "1";
}

/**
 * Fastify preHandler of the ways to send a mail the user wrote themselves: send,
 * compose, reply and forward, and nothing else. As requireEntitled, but with
 * FREE_OWN_SEND_ENABLED open to them a Free user passes too, marked so that the
 * route takes room in their daily limit first (mail/free-send-limit.ts).
 * A hard-walled user never passes. While the switch is off this is requireEntitled.
 */
export async function requireOwnSend(request: FastifyRequest, reply: FastifyReply) {
  if (!PAYWALL_ENABLED) return;

  const who = await loadPlanRole(request, reply);
  if (!who) return;
  if (isEntitled(who.tier, who.role)) return;
  const { userId } = request as unknown as { userId: string };
  if (!canSendOwnMail(userId, who.tier, who.role)) {
    return reply.code(403).send(ENTITLEMENT_REQUIRED_BODY);
  }
  markFreeSender(request);
}

/** requireOwnSend for a way to send that Free has only had since the new plans. */
export async function requireSendOnNewPlans(request: FastifyRequest, reply: FastifyReply) {
  const { userId } = request as unknown as { userId?: string };
  if (userId && plansV2OpenTo(userId)) return requireOwnSend(request, reply);
  return requireEntitled(request, reply);
}

/**
 * Fastify preHandler that admits anyone who can use the app at all — everyone
 * except a hard-walled user in pure subscriber-only mode. With the usable free
 * tier this lets FREE users reach the core read/classify surfaces (inbox,
 * firewall, mail + calendar reads, briefing). Paid mutations inside those
 * routes stay gated by a per-route requireEntitled or per-tool planHasFeature,
 * and free volume is bounded by the free daily cost cap. Mirrors the client's
 * `paywalled` gate so server and app agree on who gets in.
 *
 * Zero-cost no-op pre-launch (PAYWALL_ENABLED off): returns before any DB read.
 */
export async function requireAppAccess(request: FastifyRequest, reply: FastifyReply) {
  if (!PAYWALL_ENABLED) return;

  const who = await loadPlanRole(request, reply);
  if (!who) return;
  if (isHardPaywalled(who.tier, who.role)) {
    return reply.code(403).send({
      error: "An active subscription is required.",
      code: "ENTITLEMENT_REQUIRED",
    });
  }
}
