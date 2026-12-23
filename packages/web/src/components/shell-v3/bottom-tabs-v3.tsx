"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { isFullScreenReader } from "../../lib/mail-routes";
import { isNavItemActive, shellV3Tabs } from "../../lib/shell-v3";
import { Icon, Icons } from "../icons";
import { navTone } from "./nav-tone";
import { NeedsYouBadge } from "./needs-you-badge";

/**
 * The SHELL_V3 phone tab bar (below 600px; shell-ia.md §5.1): Today · Mail ·
 * Calendar · Assistant (Files makes five). Today carries the needs-you badge;
 * Assistant opens the chat full screen — there is no side for a panel. The
 * phone reader is full screen and hides the bar, as in the legacy shell.
 */
export default function BottomTabsV3({ needsYouCount }: { needsYouCount: number | null }) {
  const pathname = usePathname();
  const { t } = useT();
  const { user } = useAuth();
  if (isFullScreenReader(pathname, user)) return null;
  const tabs = shellV3Tabs(user);

  return (
    <nav
      aria-label={t("bottomTabs.nav")}
      data-testid="bottom-tabs"
      data-shell-v3=""
      className="rail:hidden fixed bottom-0 inset-x-0 z-30 border-t border-hairline bg-surface-panel/92 pb-safe backdrop-blur-xl"
    >
      <ul className={tabs.length > 4 ? "grid grid-cols-5" : "grid grid-cols-4"}>
        {tabs.map((tab) => {
          const active = isNavItemActive(pathname, tab);
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={`focus-ring flex min-h-[62px] max-tiny:min-h-14 flex-col items-center justify-center gap-1 py-2 text-role-caption transition ${
                  active ? "text-accent-deep" : "text-ink-2"
                }`}
              >
                <span className="relative flex">
                  <Icon icon={Icons[tab.icon]} size={24} className={navTone(tab.icon)} />
                  {tab.needsYou && <NeedsYouBadge count={needsYouCount} placement="corner" />}
                </span>
                <span data-tab-label className={`max-tiny:sr-only ${active ? "font-medium" : ""}`}>
                  {t(tab.labelKey)}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
