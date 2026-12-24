"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { useMediaQuery } from "../lib/use-media-query";
import { ACCOUNT_ROUTES, AccountSheet, userInitials } from "./bottom-tabs";
import NotificationBell from "./notification-bell";

// Below the rail step (globals.css, --breakpoint-rail): the phone shell.
const PHONE_QUERY = "(width < 37.5rem)";

/**
 * The phone header's right side (below 600px): the notification bell with
 * its unread count and the account avatar, each a 44px target. The bell is
 * the same notification center the rail and the sidebar open; it mounts only
 * while the phone shell shows, so a wider window does not run a third copy of
 * its socket and polling next to the rail's and the sidebar's. The avatar
 * opens the account sheet the bottom tab bar used to own.
 *
 * `parked`: the full-screen mail reader hides the header. The bell keeps
 * running there, but nothing it or the avatar opened stays on screen.
 */
export default function PhoneHeaderActions({
  centerV3 = false,
  needsYouCount = null,
  parked = false,
}: {
  /** SHELL_V3: the bell opens For you / Activity and badges needsYouCount. */
  centerV3?: boolean;
  needsYouCount?: number | null;
  parked?: boolean;
} = {}) {
  const pathname = usePathname();
  const { t } = useT();
  const { user } = useAuth();
  const phone = useMediaQuery(PHONE_QUERY);
  const [accountOpen, setAccountOpen] = useState(false);
  const closeAccount = useCallback(() => setAccountOpen(false), []);
  useEffect(() => {
    if (parked) setAccountOpen(false);
  }, [parked]);
  const initials = userInitials(user);
  const accountActive =
    accountOpen || ACCOUNT_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));

  return (
    <div className="ml-auto flex items-center gap-1">
      {user && phone && (
        <NotificationBell
          userId={user.id}
          touch
          centerV3={centerV3}
          needsYouCount={needsYouCount}
          parked={parked}
        />
      )}
      <button
        type="button"
        onClick={() => setAccountOpen(true)}
        aria-label={t("bottomTabs.account")}
        aria-haspopup="dialog"
        aria-expanded={accountOpen}
        className="focus-ring flex size-11 items-center justify-center rounded-full"
      >
        <span
          aria-hidden="true"
          className={`flex size-8 items-center justify-center rounded-full bg-gradient-to-br from-accent-solid to-accent-solid-hover text-role-caption font-bold text-accent-solid-ink ring-2 transition ${
            accountActive ? "ring-accent" : "ring-transparent"
          }`}
        >
          {initials || "?"}
        </span>
      </button>
      {accountOpen && <AccountSheet onClose={closeAccount} initials={initials} />}
    </div>
  );
}
