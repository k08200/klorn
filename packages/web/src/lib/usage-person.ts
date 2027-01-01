/**
 * What each kind of account reads about its AI use (GET /api/usage/share `person`,
 * api billing/usage-person.ts): which view, how many days, and the ways on once the
 * week is used up. Free of React, so packages/api can test it (web-usage-person.test.ts).
 */

import type { UsagePerson, WeeklyTasteWire } from "@klorn/contract";
import type { AiShare } from "./ai-share";
import { parseTastes } from "./plans-v2";

/** Where the model and the own key are chosen (components/ai-model-card.tsx, byok-keys-section.tsx). */
export const MODEL_ANCHOR = "ai-model";
export const PLANS_ANCHOR = "plans";
export const MODEL_HREF = `/settings/plan#${MODEL_ANCHOR}`;
export const OWN_KEY_HREF = "/settings/assistant#own-ai-key";
export const EXTRA_USAGE_ANCHOR = "extra-usage";
export const OWN_LIMIT_ANCHOR = "own-ai-limit";

/** From here on the week is worth a word: not before, so that nobody is made to count. */
export const NEARLY_USED_PERCENT = 80;
const DAY_MS = 86_400_000;
const WHO: readonly string[] = ["free", "trial", "paid", "seat"];

/** Null for an older API, or junk: the bar alone is shown then. */
export function parseUsagePerson(raw: unknown): UsagePerson | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Partial<UsagePerson>;
  if (!WHO.includes(value.who ?? "") || typeof value.plan !== "string") return null;
  return {
    who: value.who as UsagePerson["who"],
    plan: value.plan,
    trialEndsAt: value.trialEndsAt ?? null,
    tastes: value.tastes ? parseTastes(value.tastes) : null,
    most: Array.isArray(value.most) ? value.most : [],
    smaller: value.smaller ?? null,
    ownKeyMonthCents: value.ownKeyMonthCents ?? null,
    pot: value.pot ?? null,
    maxOnSale: value.maxOnSale === true,
  };
}

/** Whole days until then, the running one included; 1 = it ends within a day. */
export function daysLeft(endsAt: string, now: Date): number {
  return Math.max(1, Math.ceil((Date.parse(endsAt) - now.getTime()) / DAY_MS));
}

/** The percent used of what this person's AI comes from: the team's pot, or their own week. */
export function usedPercent(share: AiShare, person: UsagePerson | null): number {
  return person?.pot?.usedPercent ?? share.percent;
}

/** Free counts pieces, and an own key has no limit of Klorn's: neither gets the bar. */
export function showsWeek(share: AiShare, person: UsagePerson | null): boolean {
  return person?.who !== "free" && !share.ownKey;
}

export type WayOn = "extra" | "ownKey" | "pro" | "max" | "ownLimit";

/** What helps now that something rests, the simplest first; at most two. */
export function waysOn(share: AiShare, person: UsagePerson | null, native: boolean): WayOn[] {
  if (share.state === "open") return [];
  if (share.state === "own_limit") return ["ownLimit"];
  const ways: WayOn[] = [];
  // The phone app points at no purchase on the web (App Store 3.1.1).
  if (!native && share.state !== "paused_today") {
    if (person?.who === "free" || person?.plan === "FREE") ways.push("pro");
    else if (share.extra?.onSale) ways.push("extra");
    else if (person?.plan === "PRO" && person.maxOnSale) ways.push("max");
  }
  if (!share.ownKey) ways.push("ownKey");
  return ways;
}

/** The two choices offered once most of the week is used, before anything stops. */
export function nearlyUsedWays(
  share: AiShare,
  person: UsagePerson | null,
  native: boolean,
): Array<"smaller" | "extra"> {
  const near = usedPercent(share, person) >= NEARLY_USED_PERCENT;
  if (!near || share.state !== "open" || !showsWeek(share, person)) return [];
  const ways: Array<"smaller" | "extra"> = [];
  if (person?.smaller) ways.push("smaller");
  if (share.extra?.onSale && !native) ways.push("extra");
  return ways;
}

/** What is left of a Free account's counts, the scarcest first. */
export function countsLeft(tastes: readonly WeeklyTasteWire[]) {
  return tastes
    .map(({ kind, used, limit }) => {
      const left = Math.max(0, limit - used);
      return { kind, left, percent: limit > 0 ? Math.round((left / limit) * 100) : 0 };
    })
    .sort((a, b) => a.percent - b.percent);
}
