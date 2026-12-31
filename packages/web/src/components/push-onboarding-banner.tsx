"use client";

/**
 * Push onboarding banner — surfaces the "Enable notifications" call-to-action
 * outside of /settings, where users would otherwise never find it. Enabling is
 * a real user gesture (button click), which is the only reliable way to request
 * notification permission — the gesture-less auto-subscribe in PushRegister is
 * silently ignored by most browsers, so this banner is the dependable path.
 *
 * Shows only when:
 *   1. Not running in the Capacitor native shell — native push goes through
 *      FCM/APNs (registerNativePush), not Web Push.
 *   2. Web Push is usable on this platform. Desktop and Android browsers deliver
 *      Web Push from a normal tab (no install required), so we offer it there.
 *      iOS is the exception: it delivers Web Push only from an installed PWA and
 *      pushManager.subscribe() throws in a Safari tab, so iOS Safari users get
 *      IosInstallHint's Add-to-Home-Screen card, and this banner once they open
 *      the installed app (lib/alert-devices.ts shouldOfferPushBanner).
 *   3. Browser supports Notification + PushManager.
 *   4. Notification.permission === "default" (not granted, not denied).
 *   5. The browser has no existing pushManager subscription.
 *   6. User is logged in (we need an auth token to register the subscription).
 *   7. User has not dismissed the banner within the last 24h.
 *   8. Not on /onboarding: its last step offers alerts inline (finish-extras.tsx),
 *      and one ask at a time is enough. Eligibility is re-checked when the
 *      user leaves /onboarding, so alerts enabled there do not raise this banner.
 *
 * Two placements, one per device class, so it never covers a control:
 *   floating (root layout)  from 600px: a card at the bottom of the window.
 *   inline (the app shell)  below 600px, on the home screen and Settings: a card
 *                           at the top of the page. The bottom of a phone holds
 *                           the tab bar, and Reply / Later / Done in the reader.
 *
 * On the People home (PEOPLE_HOME) it is inline at every width: the bottom of
 * its sheet holds Send and the question bar. It is away while a mail is being
 * answered or asked about there (people-home.css `.push-ask`).
 */

import { usePathname } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { shouldOfferPushBanner } from "../lib/alert-devices";
import { useAuth } from "../lib/auth";
import { TODAY_HOME } from "../lib/home";
import { useT } from "../lib/i18n";
import { isNativePlatform } from "../lib/native/capacitor";
import { peopleHomeOn } from "../lib/people-home-flag";
import {
  fetchVapidKey,
  getOrCreatePushSubscription,
  getSwRegistration,
  registerSubscriptionWithServer,
} from "../lib/push";
import { useMediaMatch } from "./mail/use-media-match";
import Button from "./ui/button";

const DISMISS_KEY = "klorn-push-banner-dismissed-at";
const LEGACY_KEY_PREFIX = "ev" + "e";
const LEGACY_DISMISS_KEY = `${LEGACY_KEY_PREFIX}-push-banner-dismissed-at`;
const DISMISS_TTL_MS = 24 * 60 * 60 * 1000;

/** From the rail breakpoint (globals.css --breakpoint-rail) there is no bottom tab bar. */
const WIDE = "(min-width: 37.5rem)";
/** Here the card would push the People home's own button under the tab bar. */
const LOW = "(max-height: 37.49rem)";

export default function PushOnboardingBanner({ inline = false }: { inline?: boolean }) {
  const { token, loading, user } = useAuth();
  const { t } = useT();
  const pathname = usePathname();
  const onOnboarding = pathname?.startsWith("/onboarding") === true;
  const wide = useMediaMatch(WIDE);
  const onPeopleHome = pathname === TODAY_HOME && peopleHomeOn(user);
  const low = useMediaMatch(LOW);
  const placed = wide !== null && low !== null && (onPeopleHome ? inline && !low : wide !== inline);
  const titleId = useId();
  const [show, setShow] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (loading || !token || onOnboarding || !placed) return;

    let cancelled = false;
    (async () => {
      const eligible = await isEligible();
      if (!cancelled) setShow(eligible);
    })();

    return () => {
      cancelled = true;
    };
  }, [token, loading, onOnboarding, placed]);

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
      localStorage.removeItem(LEGACY_DISMISS_KEY);
    } catch {
      // localStorage unavailable (private mode); banner just won't suppress
    }
    setShow(false);
  };

  const enable = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setError(
          permission === "denied" ? t("pushBanner.error.blocked") : t("pushBanner.error.required"),
        );
        setSubmitting(false);
        return;
      }

      const publicKey = await fetchVapidKey();
      if (!publicKey) throw new Error(t("pushBanner.error.noKey"));

      const reg = await getSwRegistration();
      const sub = await getOrCreatePushSubscription(reg, publicKey);
      await registerSubscriptionWithServer(sub);

      setShow(false);
    } catch (err) {
      console.error("[PUSH-BANNER] enable failed:", err);
      setError(err instanceof Error ? err.message : t("pushBanner.error.enable"));
    } finally {
      setSubmitting(false);
    }
  };

  if (!show || onOnboarding || !placed) return null;

  if (inline) {
    return (
      <section
        aria-labelledby={titleId}
        className="push-ask mx-4 mt-3 rounded-card border border-hairline bg-surface-elevated p-4"
      >
        {/* Not a heading: the card renders above the page's own h1. */}
        <p id={titleId} className="text-role-label text-ink">
          {t("pushBanner.title")}
        </p>
        <p className="mt-0.5 text-role-caption text-ink-2">{t("pushBanner.body")}</p>
        {error && (
          <p role="alert" className="mt-1.5 text-role-caption text-state-danger-ink">
            {error}
          </p>
        )}
        <div className="mt-3 flex justify-end gap-2">
          <Button
            variant="secondary"
            size="lg"
            className="min-h-11"
            onClick={dismiss}
            disabled={submitting}
          >
            {t("pwa.update.later")}
          </Button>
          <Button
            variant={onPeopleHome ? "secondary" : "primary"}
            size="lg"
            className="min-h-11"
            onClick={enable}
            disabled={submitting}
          >
            {submitting ? t("pushBanner.enabling") : t("pushBanner.enable")}
          </Button>
        </div>
      </section>
    );
  }

  // Not a dialog: it asks for nothing now, and an open dialog keeps the window
  // from loading a new version or a lost file by itself (lib/app-update.ts).
  return (
    <section
      aria-label={t("pushBanner.label")}
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[90] w-[min(94vw,420px)] bg-surface-panel border border-line rounded-control shadow-2xl shadow-slate-900/15 px-4 py-3.5 flex items-start gap-3 animate-slide-up pb-safe"
    >
      <div className="w-10 h-10 rounded-control bg-gradient-to-br from-accent-light to-sky-600 flex items-center justify-center text-base shrink-0">
        <span aria-hidden="true">🔔</span>
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-role-body font-medium text-ink">{t("pushBanner.title")}</p>
        <p className="text-role-caption text-ink-mid mt-0.5">{t("pushBanner.body")}</p>
        {error && <p className="text-role-caption text-state-danger-ink mt-1.5">{error}</p>}
        <div className="flex gap-2 mt-2.5">
          <button
            type="button"
            onClick={enable}
            disabled={submitting}
            className="px-3 py-1.5 text-role-caption font-medium bg-accent-solid hover:bg-accent-solid-hover disabled:bg-surface-hover disabled:text-ink-dim text-accent-solid-ink rounded-control transition"
          >
            {submitting ? t("pushBanner.enabling") : t("pushBanner.enable")}
          </button>
          <button
            type="button"
            onClick={dismiss}
            disabled={submitting}
            className="px-3 py-1.5 text-role-caption font-medium text-ink-mid hover:text-ink transition"
          >
            {t("pwa.update.later")}
          </button>
        </div>
      </div>
      <button
        type="button"
        onClick={dismiss}
        disabled={submitting}
        aria-label={t("common.close")}
        className="text-ink-dim hover:text-ink transition text-lg leading-none -mr-1 -mt-0.5"
      >
        ×
      </button>
    </section>
  );
}

async function isEligible(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!("Notification" in window) || !("PushManager" in window)) return false;
  if (!("serviceWorker" in navigator)) return false;

  // Native shell delivers push via FCM/APNs; an iPhone Safari tab cannot
  // subscribe and gets the home-screen card (IosInstallHint) instead; the
  // installed iPhone app, Android and desktop browsers get this banner.
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    (navigator as { standalone?: boolean }).standalone === true;
  if (
    !shouldOfferPushBanner({
      userAgent: navigator.userAgent,
      standalone,
      native: isNativePlatform(),
    })
  ) {
    return false;
  }

  if (Notification.permission !== "default") return false;

  try {
    const legacyDismissed = localStorage.getItem(LEGACY_DISMISS_KEY);
    if (legacyDismissed) {
      localStorage.setItem(DISMISS_KEY, legacyDismissed);
      localStorage.removeItem(LEGACY_DISMISS_KEY);
    }
    const dismissedAt = Number(localStorage.getItem(DISMISS_KEY) || 0);
    if (dismissedAt && Date.now() - dismissedAt < DISMISS_TTL_MS) return false;
  } catch {
    // ignore — proceed to show
  }

  // Already subscribed? skip.
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    if (reg) {
      const existing = await reg.pushManager.getSubscription();
      if (existing) return false;
    }
  } catch {
    // SW lookup failed — still show (registering is part of the enable flow)
  }

  return true;
}
