"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { peopleHomeOn } from "../lib/people-home-flag";

/**
 * The primary Google grant died and the user is still inside the app.
 *
 * This happens without any action on their part: Google returns no
 * refresh_token, the access token expires, and nothing can renew it — the
 * server reports `googleNeedsReconnect` and the background sync then fails
 * every 60 seconds forever. Someone who also connected an IMAP inbox is not
 * bounced to onboarding, so without this they are never told at all; their
 * Gmail simply stops arriving.
 *
 * Deliberately not shown on /onboarding: that page carries its own notice, and
 * two versions of the same warning on one screen reads as a fault in the app.
 *
 * With the People frame it stands `inline` at the top of the page: below the frame, where the
 * root layout puts it, nobody sees it.
 */
export default function GoogleReconnectBanner({ inline = false }: { inline?: boolean }) {
  const { user, googleNeedsReconnect } = useAuth();
  const { t } = useT();
  const pathname = usePathname();

  if (!user || !googleNeedsReconnect || inline !== peopleHomeOn(user)) return null;
  if (pathname?.startsWith("/onboarding") || pathname?.startsWith("/login")) return null;

  return (
    <div
      data-testid="google-reconnect-banner"
      role="status"
      className={`flex flex-wrap items-center gap-x-3 border-notice-border bg-notice-bg px-4 py-2 text-role-caption leading-5 text-notice-ink ${
        inline ? "mx-4 mt-4 rounded-card border" : "justify-center gap-y-1 border-b"
      }`}
    >
      <span>{t("reconnect.googleExpired")}</span>
      <Link
        href="/onboarding"
        className="font-semibold text-notice-ink-strong inline-flex min-h-11 items-center underline underline-offset-2 transition duration-300 ease-fluid hover:no-underline focus-ring"
      >
        {t("reconnect.googleAction")}
      </Link>
    </div>
  );
}
