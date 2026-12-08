// Where a Google / Naver / Apple sign-in lands. Free of React and Next imports
// so packages/api can test it (the web package has no unit-test runner).
//
// /login's `?next=` cannot ride the provider round trip, so the login page
// keeps it in this tab's sessionStorage just before the redirect and the
// callback reads it back once. Without it, a visitor sent to sign in from the
// pricing CTA or the Mac app's "Upgrade" link (both `next=/billing`) landed
// on onboarding and never reached checkout.

import { isMailOptionalPath, pathOfHref } from "./mail-optional";
import type { HandleStorage } from "./pending-handle-store";
import { safeRelativePath } from "./safe-path";

export const SOCIAL_NEXT_STORAGE_KEY = "klorn-social-next";
/** As long as the sign-in binding lives (lib/login-binding.ts). */
export const SOCIAL_NEXT_MAX_AGE_MS = 15 * 60_000;

const ONBOARDING = "/onboarding";
const LINK_COMPLETE = "/link/complete";
const SIGN_IN_FLOW_PREFIXES: readonly string[] = ["/login", "/auth"];

function isSignInFlow(path: string): boolean {
  return SIGN_IN_FLOW_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

/** A `next` worth carrying: a strict same-origin path outside the sign-in flow. */
function carriableNext(value: unknown): string | null {
  const href = safeRelativePath(value);
  if (href === null || isSignInFlow(pathOfHref(href))) return null;
  return href;
}

function fieldOf(value: unknown, field: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[field]
    : undefined;
}

function forget(storage: HandleStorage | null): void {
  try {
    storage?.removeItem(SOCIAL_NEXT_STORAGE_KEY);
  } catch {
    // Storage blocked: nothing was stored either.
  }
}

/**
 * Called as a provider sign-in starts. A safe `next` is kept; anything else
 * (including none) clears what an earlier, abandoned sign-in left behind.
 */
export function rememberSocialNext(
  storage: HandleStorage | null,
  next: string | null,
  now: number,
): void {
  const href = carriableNext(next);
  if (href === null) {
    forget(storage);
    return;
  }
  try {
    storage?.setItem(SOCIAL_NEXT_STORAGE_KEY, JSON.stringify({ p: href, at: now }));
  } catch {
    // Storage blocked: the sign-in lands where it always did.
  }
}

/** The kept `next`, once: removed on read, re-validated, null when stale. */
export function takeSocialNext(storage: HandleStorage | null, now: number): string | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(SOCIAL_NEXT_STORAGE_KEY);
  } catch {
    return null;
  }
  forget(storage);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const at = fieldOf(parsed, "at");
    if (typeof at !== "number") return null;
    const age = now - at;
    if (age < 0 || age > SOCIAL_NEXT_MAX_AGE_MS) return null;
    return carriableNext(fieldOf(parsed, "p"));
  } catch {
    return null;
  }
}

export interface SocialSignInLanding {
  /** What takeSocialNext returned (validated again here). */
  next: string | null;
  /** Gmail is connected, so the app can sync and every page is open. */
  mailConnected: boolean;
  /** The user's home (lib/home.ts homePath). */
  home: string;
  /** An account link in this tab is waiting for the session (/link/complete). */
  resumeLink: boolean;
}

/**
 * The page after a social sign-in. A waiting account link comes first. With
 * mail connected: the kept `next`, else home. Without: the kept `next` only
 * when it opens without a mailbox (/billing, /settings…), else onboarding's
 * Connect step, exactly as before.
 */
export function socialSignInDestination(landing: SocialSignInLanding): string {
  if (landing.resumeLink) return LINK_COMPLETE;
  const next = carriableNext(landing.next);
  if (landing.mailConnected) return next ?? landing.home;
  if (next !== null && isMailOptionalPath(next)) return next;
  return ONBOARDING;
}
