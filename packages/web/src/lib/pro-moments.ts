/**
 * In-app Pro moments (paid-launch plan B1, B3, B4): what a Free user is
 * offered, and when. Value first, one prompt per moment, dismissible, never
 * blocking:
 *
 * - B1: the daily AI allowance is used up → one banner on Today / Inbox, once
 *   per allowance day (GET /api/billing/status `aiAllowance`).
 * - B3: "Draft reply · Pro" in the reader opens the offer instead of a refusal.
 * - B4: the second-mailbox gate offers the trial directly.
 *
 * The offer line quotes the price from lib/pricing.ts and the trial length the
 * API's checkout grants (`trialDays`, api config TRIAL_DAYS); nothing here
 * hard-codes either. Free of React and Next imports so packages/api can test
 * it (the web package has no unit-test runner).
 */

import { proPrice } from "./pricing";

/** A user the API has said is on Free. Only an explicit `entitled: false`
 *  counts: the paywall off answers true, and an older API leaves it out. */
export function isFreeUser(user: { entitled?: boolean } | null | undefined): boolean {
  return user?.entitled === false;
}

/** Drafting is Pro for them. Under the new plans Free drafts a few times a week. */
export function draftsNeedPro(
  user: { entitled?: boolean; newFree?: boolean } | null | undefined,
): boolean {
  return isFreeUser(user) && user?.newFree !== true;
}

/** GET /api/billing/status `aiAllowance` (api billing/cost-guard.ts). Cents. */
export interface AiAllowance {
  usedCents: number;
  limitCents: number;
  exhausted: boolean;
  /** The next 00:00 UTC, when the allowance starts over. */
  resetsAt: string;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** The allowance, or null for null (Pro, paywall off), an older API or junk. */
export function parseAiAllowance(raw: unknown): AiAllowance | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (!isCount(value.usedCents) || !isCount(value.limitCents)) return null;
  if (typeof value.exhausted !== "boolean" || typeof value.resetsAt !== "string") return null;
  if (Number.isNaN(Date.parse(value.resetsAt))) return null;
  return {
    usedCents: value.usedCents,
    limitCents: value.limitCents,
    exhausted: value.exhausted,
    resetsAt: value.resetsAt,
  };
}

/**
 * Whether the allowance banner shows: today's allowance is used up and the
 * banner has not been shown for this allowance day yet. `seenResetsAt` is the
 * `resetsAt` it was last shown for; a new day brings a new `resetsAt`.
 */
export function shouldShowAllowanceBanner(
  allowance: AiAllowance | null,
  seenResetsAt: string | null,
): boolean {
  if (!allowance?.exhausted) return false;
  return seenResetsAt !== allowance.resetsAt;
}

/** The next 00:00 UTC, as the API writes `resetsAt`. */
export function nextAllowanceReset(now: Date): string {
  const next = new Date(now.getTime());
  next.setUTCHours(24, 0, 0, 0);
  return next.toISOString();
}

/**
 * Whether the banner needs the status read at all: not once it has been shown
 * for today's allowance (`seenResetsAt` is today's reset), so a Free user's
 * later visits that day cost no request. A clock that disagrees with the
 * server's only costs one extra read.
 */
export function allowanceBannerNeedsRead(seenResetsAt: string | null, now: Date): boolean {
  return seenResetsAt !== nextAllowanceReset(now);
}

const ALLOWANCE_SEEN_PREFIX = "klorn.proMoment.aiAllowance.";

/** Per user, so a second account on this browser is not silenced by the first. */
function allowanceSeenKey(userId: string): string {
  return `${ALLOWANCE_SEEN_PREFIX}${userId}`;
}

export function readAllowanceBannerSeen(userId: string): string | null {
  try {
    return localStorage.getItem(allowanceSeenKey(userId));
  } catch {
    // Storage unavailable (private mode): treat as never shown.
    return null;
  }
}

export function markAllowanceBannerSeen(userId: string, resetsAt: string): void {
  try {
    localStorage.setItem(allowanceSeenKey(userId), resetsAt);
  } catch {
    // Storage unavailable: the banner may show again on the next visit today.
  }
}

/** The reset as a time in the reader's zone ("9:00 AM" in Seoul), or null. */
export function allowanceResetTime(
  resetsAt: string,
  locale: string,
  timeZone: string,
): string | null {
  const at = new Date(resetsAt);
  if (Number.isNaN(at.getTime())) return null;
  try {
    return at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", timeZone });
  } catch {
    // An unknown zone name: say it without the time rather than throw.
    return null;
  }
}

/** GET /api/billing/status `trialDays`: a whole number of days, or null. */
export function parseTrialDays(raw: unknown): number | null {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : null;
}

export interface CopyLine {
  key: string;
  vars: Record<string, string>;
}

/** "Pro is $19.99/month after an N-day free trial…", or the price alone when
 *  the API grants no trial or did not say. */
export function trialOfferLine(
  trialDays: number | null,
  native: boolean,
  newPlans = false,
): CopyLine {
  const price = proPrice(native, newPlans);
  if (trialDays && trialDays > 0) {
    return { key: "proOffer.trialLine", vars: { price, days: String(trialDays) } };
  }
  return { key: "proOffer.priceLine", vars: { price } };
}

/** The trial button names the trial only when there is one. */
export function startTrialLabel(trialDays: number | null): CopyLine {
  if (trialDays && trialDays > 0) {
    return { key: "proOffer.startTrial", vars: { days: String(trialDays) } };
  }
  return { key: "proFeature.upgrade", vars: {} };
}

/**
 * Whether the offer can start a web checkout right here. Never inside the
 * native app (App Store 3.1.1: its purchase lives on /billing), and not when
 * the server says web checkout is not configured; an older API that does not
 * say keeps the button.
 */
export function canStartWebTrial(opts: {
  native: boolean;
  webCheckoutAvailable: boolean | undefined;
}): boolean {
  return !opts.native && opts.webCheckoutAvailable !== false;
}
