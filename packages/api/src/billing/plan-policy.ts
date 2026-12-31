/**
 * What each plan includes since 31 December 2026 (docs/design/pricing-tiers.md),
 * for users PLANS_V2_ENABLED is open to. While it is closed nothing here says
 * anything and every gate answers as before.
 *
 * Free is the whole mail sorting, plus a weekly taste of what Pro does without
 * counting. What Free does not have at all stays behind requireEntitled.
 */

import type { TasteKind } from "@klorn/contract";
import { plansV2OpenTo } from "../config.js";
import { CURATED_MODEL_IDS, FREE_CHAT_MODEL, modelsForPlan } from "../llm/model-catalog.js";
import { type FeatureKey, isEntitled, planHasFeature } from "./stripe.js";

/** How often a week, Monday to Monday UTC. */
export const FREE_WEEKLY_TASTES: Readonly<Record<TasteKind, number>> = {
  reply_draft: 10,
  question: 15,
  from_mail: 5,
  summary: 5,
  bulk: 1,
};

export const TASTE_KINDS = Object.keys(FREE_WEEKLY_TASTES) as TasteKind[];

/** A tidy-up of more mails than this at once is a bulk one. */
export const BULK_FROM = 10;

/** `plan` is always the effective plan (org/effective-tier.ts). */
export interface PlanHolder {
  userId: string;
  plan: string;
  role?: string | null;
}

/** On Free under the new plans: tastes are counted, and what runs by itself is off. */
export function onNewFree({ userId, plan, role }: PlanHolder): boolean {
  return plansV2OpenTo(userId) && !isEntitled(plan, role ?? undefined);
}

/** Work that runs without being asked: Free had it, and under the new plans has not. */
const NOT_ON_NEW_FREE: ReadonlySet<FeatureKey> = new Set(["autonomous_agent", "agent_mode_auto"]);

/** planHasFeature under the plans open to this user. */
export function planIncludes(holder: PlanHolder, feature: FeatureKey): boolean {
  if (NOT_ON_NEW_FREE.has(feature) && onNewFree(holder)) return false;
  // effective-tier: resolved
  const { plan, role } = holder;
  return planHasFeature(plan, feature, role ?? undefined);
}

const OPUS_PLANS: ReadonlySet<string> = new Set(["MAX", "ENTERPRISE"]);

/** The models a user may pick on Klorn's AI: Haiku; Pro and a seat add Sonnet; Max adds Opus. */
export function modelsOnKlornAi({ userId, plan, role }: PlanHolder): string[] {
  const entitled = isEntitled(plan, role ?? undefined);
  if (!plansV2OpenTo(userId)) return modelsForPlan(entitled);
  if (!entitled) return [FREE_CHAT_MODEL];
  if (role === "ADMIN" || OPUS_PLANS.has(plan)) return [...CURATED_MODEL_IDS];
  return CURATED_MODEL_IDS.filter((id) => !id.includes("opus"));
}

/** An own key pays for the AI, on every plan. It never opens a feature of a higher one. */
export function mayUseOwnKey({ userId, plan, role }: PlanHolder): boolean {
  return plansV2OpenTo(userId) || isEntitled(plan, role ?? undefined);
}
