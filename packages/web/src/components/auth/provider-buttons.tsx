"use client";

import type { AuthProviderId } from "@klorn/contract";
import { type MouseEvent, useEffect, useState } from "react";
import { API_BASE } from "../../lib/api";
import { captureFirstTouchAttribution, storedAttribution } from "../../lib/attribution";
import { useT } from "../../lib/i18n";
import { browserSessionStorage } from "../../lib/link-complete";
import { followBoundLoginLink } from "../../lib/login-binding";
import { rememberSocialNext } from "../../lib/social-sign-in";
import { AppleMark, GoogleMark, NaverMark } from "./provider-marks";

/**
 * The OAuth lane of the login page.
 *
 * All providers share ONE surface treatment. The previous page gave Google a
 * filled warm-grey slab and Apple/Naver thin outlines, which read as a ranking
 * we never meant — and stone-* is a warm family inside a cool slate system, so
 * in the dark theme it landed as a glaring near-white block. Uniform rows let
 * the official mark do the identifying, which is also what Google's and
 * Apple's branding guidelines ask for (neutral button, unaltered mark).
 *
 * Google renders unconditionally: it must never be held hostage to the
 * /api/auth/providers probe. Apple and Naver arrive with that response, so
 * they animate open from zero height instead of shoving the email form down
 * a few hundred ms after paint.
 */

/** Order is deliberate: Google first — it is also the Gmail connection. */
const EXTRA_ORDER: readonly AuthProviderId[] = ["apple", "naver"];

// Control radius and the label type role (productization plan §2). Flat: no
// press squash, colour change only, so reduced motion needs no special case.
const ROW_CLASS =
  "flex h-11 w-full items-center justify-center gap-3 rounded-control border border-line " +
  "bg-surface-panel text-role-label text-ink transition-colors duration-120 ease-fluid " +
  "hover:border-line-strong hover:bg-surface-hover focus-ring";

interface ProviderButtonsProps {
  /** Extra providers advertised by the server (google is implicit). */
  extraProviders: readonly AuthProviderId[];
  /** True once the providers probe has settled — drives the reveal. */
  resolved: boolean;
  /** Native shell intercepts Google and runs the system-browser flow. */
  onGoogleClick: (e: MouseEvent) => void;
  /** Native shell intercepts Apple the same way (the Capacitor relay). */
  onAppleClick?: (e: MouseEvent) => void;
  /** Invite-only deployments relabel Google as the approved-user path. */
  googleLabel?: string;
  /** /login's `?next=` (null when none): kept in this tab across the provider round trip. */
  next: string | null;
}

export default function ProviderButtons({
  extraProviders,
  resolved,
  onGoogleClick,
  onAppleClick,
  googleLabel,
  next,
}: ProviderButtonsProps) {
  const { t } = useT();
  const extras = EXTRA_ORDER.filter((id) => extraProviders.includes(id));

  // Google's leg leaves our origin, so the captured inflow has to ride the
  // request itself — the server signs it into the OAuth state and stamps it on
  // the account it creates. Read after mount, never during render: localStorage
  // is not available on the server and would desync hydration.
  const [attr, setAttr] = useState<string | null>(null);
  useEffect(() => {
    // React runs child effects before the parent's, so on a first visit this
    // fires before the login page's own capture effect and the store is still
    // empty — every OAuth signup then lands with attribution NULL (0/15 users
    // as of 2026-09-08). Capture is idempotent (first touch wins), so do it
    // here before reading instead of depending on effect order.
    captureFirstTouchAttribution();
    setAttr(storedAttribution());
  }, []);
  const googleHref = attr
    ? `${API_BASE}/api/auth/google/login?attr=${encodeURIComponent(attr)}`
    : `${API_BASE}/api/auth/google/login`;

  return (
    <div>
      <a
        href={googleHref}
        onClick={(event) => {
          // The native shell takes the click over; otherwise the sign-in is
          // bound to this browser (lib/login-binding.ts).
          onGoogleClick(event);
          // A click the native shell took over never reaches the web callback.
          if (!event.defaultPrevented) {
            rememberSocialNext(browserSessionStorage(), next, Date.now());
          }
          followBoundLoginLink(event, googleHref);
        }}
        className={ROW_CLASS}
      >
        <GoogleMark />
        {googleLabel ?? t("auth.continueWithGoogle")}
      </a>

      {/* 0fr → 1fr on a grid row is the one height transition that works
          without a hardcoded max-height, so the reveal cannot clip a button
          if a third provider ever lands here. */}
      <div
        className={`grid transition-[grid-template-rows] duration-500 ease-fluid motion-reduce:transition-none ${
          resolved && extras.length > 0 ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        }`}
      >
        {/* The clip box is widened by 4px each side (and padded back) so a
            focused row's 2px-offset outline is not cut off by overflow-hidden. */}
        <div className="-mx-1 overflow-hidden">
          <div className="space-y-2 px-1 pb-1 pt-2">
            {extras.map((id) => (
              <a
                key={id}
                href={`${API_BASE}/api/auth/${id}/login`}
                onClick={(event) => {
                  rememberSocialNext(browserSessionStorage(), next, Date.now());
                  if (id === "apple") onAppleClick?.(event);
                  followBoundLoginLink(event, `${API_BASE}/api/auth/${id}/login`);
                }}
                className={ROW_CLASS}
              >
                {id === "apple" ? <AppleMark /> : <NaverMark />}
                {id === "apple" ? t("auth.continueWithApple") : t("auth.continueWithNaver")}
              </a>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
