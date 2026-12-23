"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useState } from "react";
import { useAuth } from "../../lib/auth";
import { TODAY_HOME } from "../../lib/home";
import { useT } from "../../lib/i18n";
import { isNavItemActive, shellV3Nav } from "../../lib/shell-v3";
import { ACCOUNT_ROUTES, AccountSheet, userInitials } from "../bottom-tabs";
import { Icon, Icons } from "../icons";
import NotificationBell from "../notification-bell";
import { AssistantToggle } from "./assistant-toggle";
import { navTone } from "./nav-tone";
import { NeedsYouBadge } from "./needs-you-badge";

/**
 * The SHELL_V3 rail — the collapsed nav of a narrow desktop window (600px up
 * to the sidebar's 840px; shell-ia.md §5.1): the same Today · Mail · Calendar
 * (· Files) as icons with labels, the needs-you badge on Today, the bell and
 * the Assistant toggle, and the account button at the bottom (the account
 * sheet the legacy rail opens). Every target is at least 44px.
 */
export default function NavRailV3({ needsYouCount }: { needsYouCount: number | null }) {
  const pathname = usePathname();
  const { t } = useT();
  const { user } = useAuth();
  const [accountOpen, setAccountOpen] = useState(false);
  const closeAccount = useCallback(() => setAccountOpen(false), []);
  if (!user) return null;
  const items = shellV3Nav(user);
  const initials = userInitials(user);
  const accountActive =
    accountOpen || ACCOUNT_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));

  return (
    <>
      <aside
        data-testid="nav-rail"
        data-shell-v3=""
        aria-label={t("shellV3.nav.sidebar")}
        className="hidden h-dvh w-[calc(72px+env(safe-area-inset-left))] shrink-0 flex-col items-center phone-landscape:w-[calc(56px+env(safe-area-inset-left))] phone-landscape:overflow-y-auto border-r border-hairline bg-surface-panel/55 pb-safe pl-safe pt-safe backdrop-blur-xl rail:flex shell-wide:hidden"
      >
        <div className="flex flex-col items-center gap-1 py-3 phone-landscape:gap-0 phone-landscape:py-1">
          <Link
            href={TODAY_HOME}
            aria-label={t("nav.v2.openToday")}
            className="focus-ring flex size-11 items-center justify-center rounded-control"
          >
            <img src="/brand/mark.svg?v=matte2" alt="" className="h-8 w-8" />
          </Link>
          <NotificationBell userId={user.id} centerV3 needsYouCount={needsYouCount} touch />
          <AssistantToggle size="rail" />
        </div>

        <nav aria-label={t("shellV3.nav.label")} className="w-full px-1.5 phone-landscape:px-1">
          <ul className="flex flex-col gap-1 phone-landscape:gap-0.5">
            {items.map((item) => {
              const active = isNavItemActive(pathname, item);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`focus-ring flex min-h-14 flex-col items-center justify-center gap-1 rounded-control py-1.5 text-center text-role-caption leading-tight transition phone-landscape:min-h-11 phone-landscape:py-0 ${
                      active ? "text-accent-deep" : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    <span
                      className={`relative flex h-7 w-12 items-center justify-center rounded-chip transition phone-landscape:h-9 phone-landscape:w-10 ${
                        active ? "bg-selected" : ""
                      }`}
                    >
                      <Icon icon={Icons[item.icon]} size={20} className={navTone(item.icon)} />
                      {item.needsYou && <NeedsYouBadge count={needsYouCount} placement="corner" />}
                    </span>
                    <span
                      className={`max-w-full break-words phone-landscape:sr-only ${active ? "font-medium" : ""}`}
                    >
                      {t(item.labelKey)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div aria-hidden="true" className="flex-1" />

        <div className="w-full px-1.5 pb-3 phone-landscape:px-1 phone-landscape:pb-1">
          <button
            type="button"
            onClick={() => setAccountOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={accountOpen}
            className={`focus-ring flex min-h-14 w-full flex-col items-center justify-center gap-1 rounded-control py-1.5 text-role-caption leading-tight transition phone-landscape:min-h-11 phone-landscape:py-0 ${
              accountActive ? "text-accent-deep" : "text-ink-2 hover:text-ink"
            }`}
          >
            <span
              aria-hidden="true"
              className={`flex h-7 w-7 items-center justify-center rounded-full bg-accent-solid text-role-caption font-bold text-accent-solid-ink ring-1 transition ${
                accountActive ? "ring-accent" : "ring-transparent"
              }`}
            >
              {initials || "?"}
            </span>
            <span className={`phone-landscape:sr-only ${accountActive ? "font-medium" : ""}`}>
              {t("tabs.account")}
            </span>
          </button>
        </div>
      </aside>
      {accountOpen && <AccountSheet onClose={closeAccount} initials={initials} />}
    </>
  );
}
