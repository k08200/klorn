/**
 * The trial-ending moment (paid-launch B5), pure — no React, so the API's
 * web-*.test.ts suites cover it. The banner: components/trial-ending-banner.tsx.
 *
 * `/api/auth/me` → `user.subscription.trialEndsAt` is Paddle's trial end
 * (api billing/trial-state.ts). The banner shows from two days before it until
 * it passes, and a dismissal holds for that trial end: an extended trial (a new
 * end) may show it again.
 */

/** `/api/auth/me` → `user.subscription`. */
export interface SubscriptionSummary {
  status: string;
  trialEndsAt: string | null;
  willRenew: boolean;
}

export const TRIAL_ENDING_LEAD_MS = 48 * 60 * 60 * 1000;

export interface TrialEnding {
  endsAt: string;
  /** The trial without a card (`/me` proTrialEndsAt): nothing is charged, the account becomes Free. */
  free?: boolean;
  /** It has just begun, and its end is not near (freeTrialBegun). */
  begun?: boolean;
  /** Paddle charges at the end (no cancel scheduled). */
  willRenew: boolean;
}

/** The trial when it ends within TRIAL_ENDING_LEAD_MS and has not ended; null otherwise. */
export function trialEndingSoon(
  sub: SubscriptionSummary | null | undefined,
  now: Date,
): TrialEnding | null {
  if (!sub || sub.status !== "trialing" || typeof sub.trialEndsAt !== "string") return null;
  const end = Date.parse(sub.trialEndsAt);
  if (!Number.isFinite(end)) return null;
  const left = end - now.getTime();
  if (left <= 0 || left > TRIAL_ENDING_LEAD_MS) return null;
  return { endsAt: sub.trialEndsAt, willRenew: sub.willRenew === true };
}

/** The same for the trial without a card. */
export function freeTrialEndingSoon(
  endsAt: string | null | undefined,
  now: Date,
): TrialEnding | null {
  const sub = { status: "trialing", trialEndsAt: endsAt ?? null, willRenew: false };
  const ending = trialEndingSoon(sub, now);
  return ending && { ...ending, free: true };
}

/**
 * The one notice that the trial without a card has begun: until it is dismissed, or
 * until the notice of its end takes its place.
 */
export function freeTrialBegun(endsAt: string | null | undefined, now: Date): TrialEnding | null {
  const end = Date.parse(endsAt ?? "");
  if (!endsAt || !(end - now.getTime() > TRIAL_ENDING_LEAD_MS)) return null;
  return { endsAt, willRenew: false, free: true, begun: true };
}

/** What a dismissal holds for: this trial's beginning, or this trial's end. */
export function trialNoticeId(notice: TrialEnding): string {
  return notice.begun ? `begun:${notice.endsAt}` : notice.endsAt;
}

/**
 * The banner's second line. A renewing trial names the web price Paddle will
 * charge — except inside the native app, which names no web price and no
 * outside payment provider (App Store 3.1.1) and only says how to stop it.
 */
export function trialEndingBodyKey(ending: TrialEnding, native: boolean): string {
  if (ending.begun) return "proMoment.trialBegun.body";
  if (ending.free) return "proMoment.trialEnding.free";
  if (!ending.willRenew) return "proMoment.trialEnding.cancelled";
  return native ? "proMoment.trialEnding.renewsNative" : "proMoment.trialEnding.renews";
}

const DISMISSED_PREFIX = "klorn.proMoment.trialEnding.";

/** The notice (trialNoticeId) this user dismissed last, or null. Per user: a shared browser. */
export function readTrialBannerDismissed(userId: string): string | null {
  try {
    return localStorage.getItem(DISMISSED_PREFIX + userId);
  } catch {
    // Storage unavailable (private mode): treat as not dismissed.
    return null;
  }
}

export function markTrialBannerDismissed(userId: string, noticeId: string): void {
  try {
    localStorage.setItem(DISMISSED_PREFIX + userId, noticeId);
  } catch {
    // Storage unavailable: the dismissal holds for this page view only.
  }
}

/** "January 15", the day the free days end, in the reader's language and time zone. */
export function trialEndDay(endsAt: string, locale: string, timeZone: string): string | null {
  const at = new Date(endsAt);
  if (Number.isNaN(at.getTime())) return null;
  const day = { month: "long", day: "numeric" } as const;
  try {
    return at.toLocaleDateString(locale, { ...day, timeZone });
  } catch {
    return at.toLocaleDateString(locale, { ...day, timeZone: "UTC" });
  }
}

/** The trial end in the user's zone and language, to the minute; null for a bad value. */
export function trialEndMoment(endsAt: string, locale: string, timeZone: string): string | null {
  const at = new Date(endsAt);
  if (Number.isNaN(at.getTime())) return null;
  try {
    return at.toLocaleString(locale, {
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    });
  } catch {
    // An unknown zone name: say it in UTC rather than throw.
    return at.toLocaleString(locale, {
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    });
  }
}
