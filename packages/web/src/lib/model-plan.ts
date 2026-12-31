/**
 * Which plan a chat model needs, in words. Until the plans of 31 Dec 2026 are open,
 * Free is Haiku and Pro has every model; then Pro has Sonnet, Max adds Opus and an
 * own key brings all of them, on Free too (api billing/plan-policy.ts).
 */

type User = { entitled?: boolean; newFree?: boolean } | null | undefined;

/** A model is only refused to a paying user, or on the new Free, under the new plans. */
const onNewPlans = (user: User): boolean => user?.entitled !== false || user.newFree === true;

export function modelNoticeKey(user: User): string {
  return onNewPlans(user) ? "taste.models" : "proFeature.chatModel";
}

/** The plan named behind a model the user cannot pick. */
export function planOfModelKey(id: string, user: User): string {
  return onNewPlans(user) && id.includes("opus")
    ? "billing.plan.max.name"
    : "billing.plan.pro.name";
}
