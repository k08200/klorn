/**
 * What a model outside the plan needs, in words. Klorn's AI runs the cheapest model
 * on Free and every model on any other plan; since the plans of 31 Dec 2026 an own
 * key brings all of them on Free too (api billing/plan-policy.ts).
 */

type User = { entitled?: boolean; newFree?: boolean } | null | undefined;

/** The new Free may use an own key, so its sentence names that way as well. */
export function modelNoticeKey(user: User): string {
  return user?.newFree === true ? "taste.models" : "proFeature.chatModel";
}

/** The plan named behind a model the user cannot pick. */
export const PLAN_OF_MODELS = "billing.plan.pro.name";
