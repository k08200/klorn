/**
 * Who may send a mail they wrote themselves (founder decision 2026-12-30): every
 * paid plan as before, and with FREE_OWN_SEND_ENABLED open to them a Free user
 * too, within a daily limit (mail/free-send-limit.ts). Prices do not change, and
 * whatever writes text with AI stays Pro. The routes (requireOwnSend) and
 * `canSendOwnMail` on /auth/me ask the same function, so page and server agree.
 */

import type { FastifyRequest } from "fastify";
import { freeOwnSendOpenTo } from "../config.js";
import { isEntitled, isHardPaywalled } from "./stripe.js";

export function canSendOwnMail(userId: string, tier: string, role?: string): boolean {
  if (isEntitled(tier, role)) return true;
  return !isHardPaywalled(tier, role) && freeOwnSendOpenTo(userId);
}

const freeSenders = new WeakSet<FastifyRequest>();

/** Set by requireOwnSend only: this request sends on the Free plan. */
export function markFreeSender(request: FastifyRequest): void {
  freeSenders.add(request);
}

export function isFreeSender(request: FastifyRequest): boolean {
  return freeSenders.has(request);
}
