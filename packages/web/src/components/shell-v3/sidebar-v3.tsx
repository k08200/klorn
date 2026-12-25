"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId } from "react";
import { useAuth } from "../../lib/auth";
import { TODAY_HOME } from "../../lib/home";
import { useT } from "../../lib/i18n";
import { isApplePlatform } from "../../lib/platform";
import { isNavItemActive, shellV3Nav } from "../../lib/shell-v3";
import { effectiveScope } from "../../lib/sidebar-v3";
import { Icon, Icons } from "../icons";
import SlotBell from "../slot-bell";
import { Kbd } from "../ui/kbd";
import { AssistantNavItem } from "./assistant-toggle";
import { navTone } from "./nav-tone";
import { NeedsYouBadge } from "./needs-you-badge";
import { SidebarAccountsV3 } from "./sidebar-accounts-v3";
import { SidebarAgenda } from "./sidebar-agenda";
import { SidebarProfile } from "./sidebar-profile";
import { SidebarScopeTabs, useStoredScope } from "./sidebar-scope-tabs";
import { SidebarTeam } from "./sidebar-team";
import { TitlebarSlot } from "./titlebar-slot";
import { useOrg } from "./use-org";

/** Opens the command palette through its own hotkey entry (Ctrl/⌘+K). */
function openPalette() {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "k",
      metaKey: isApplePlatform(),
      ctrlKey: !isApplePlatform(),
    }),
  );
}

/**
 * The SHELL_V3 sidebar (shell-ia.md §5.1, sidebar v2 2026-12-21), from 840px:
 *
 *   [K] Klorn                       🔔
 *   [ Search or ask…          Ctrl K ]
 *   ⌂ Home                      [4]   ← the one number badge
 *   ✉ Mail
 *   ▦ Calendar
 *   ✦ Assistant               Ctrl J   ← opens the right panel
 *   ( Me | Team )                      ← only for a member of an organization
 *   ─ scrolls ──────────────────────
 *   Me:   TODAY · Mon, Dec 21   09:30 | Design review   30 min · Google Meet  [Join]
 *         3 accounts ✓ ⌄   ← one row; opens to the accounts
 *   Team: ACME  8 members · 8 of 10 seats   MEMBERS  (you) · owner · …
 *   ─────────────────────────────────
 *   (KY) Kim Y.  Owner · Acme   (••)  ⌄  ← Settings · Plan & usage · Admin* · Help · Sign out
 *
 * Under the Windows app's own title bar, which has the name and the search, the
 * first two rows go and the bell moves up into it (shell-ia.md §2.3).
 *
 * The header, search, destinations and profile stay put; only the sections
 * scroll. Assistant is a row that toggles the right panel (not a page); no
 * Approvals / Briefing / Activity rows (Today and the bell), no Admin row
 * (the account menu). The agenda and account counts are information,
 * never badges: needs-you on Home stays the only number badge.
 */
export default function SidebarV3({ needsYouCount }: { needsYouCount: number | null }) {
  const pathname = usePathname();
  const { t } = useT();
  const { user } = useAuth();
  const items = shellV3Nav(user);
  const org = useOrg(user?.teams === true);
  const [storedScope, saveScope] = useStoredScope();
  const scope = effectiveScope(storedScope, org.view !== null);
  const panelId = useId();

  if (!user) return null;

  return (
    <aside
      data-testid="sidebar"
      data-shell-v3=""
      aria-label={t("shellV3.nav.sidebar")}
      className="hidden shell-wide:block w-[calc(220px+env(safe-area-inset-left))] lg:w-[calc(256px+env(safe-area-inset-left))] h-dvh shrink-0 sticky top-0"
    >
      <div className="relative flex h-full flex-col overflow-hidden bg-surface-shell pt-safe pb-safe pl-safe">
        <div className="flex items-center justify-between gap-1 px-3 py-3 win-bar:min-h-3 win-bar:p-0">
          <Link
            href={TODAY_HOME}
            aria-label={t("nav.v2.openToday")}
            className="focus-ring flex min-w-0 items-center gap-2 rounded-chip px-1 py-1 text-role-label font-semibold text-ink pointer-coarse:min-h-11 win-bar:hidden"
          >
            <img src="/brand/mark.svg?v=matte2" alt="" className="h-7 w-7" />
            <span className="text-role-head leading-none tracking-tight">Klorn</span>
          </Link>
          <div className="flex items-center gap-0.5">
            <TitlebarSlot>
              <SlotBell slot="sidebar" userId={user.id} centerV3 needsYouCount={needsYouCount} />
            </TitlebarSlot>
          </div>
        </div>

        {/* Discoverable palette for pointer users (Linear / Slack pattern). */}
        <div className="px-2 pb-2 win-bar:hidden">
          <button
            type="button"
            onClick={openPalette}
            data-testid="search-or-ask"
            className="focus-ring flex min-h-9 w-full items-center gap-2 rounded-control border border-hairline bg-surface-panel px-3 text-left text-role-meta text-ink-3 hover:bg-hover pointer-coarse:min-h-11"
          >
            <Icon icon={Icons.search} size={16} />
            <span className="flex-1 truncate">{t("shellV3.searchOrAsk")}</span>
            <Kbd keys="mod+k" />
          </button>
        </div>

        <nav aria-label={t("shellV3.nav.label")} className="px-2">
          <ul className="space-y-0.5">
            {items.map((item) => {
              const active = isNavItemActive(pathname, item);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`focus-ring relative flex h-sidebar-item min-h-9 items-center gap-3 rounded-control px-3 text-role-label transition-colors duration-120 ease-fluid pointer-coarse:min-h-11 ${
                      active
                        ? "bg-selected font-medium text-ink"
                        : "text-ink-2 hover:bg-hover hover:text-ink"
                    }`}
                  >
                    <Icon icon={Icons[item.icon]} size={16} className={navTone(item.icon)} />
                    <span className="flex-1 truncate">{t(item.labelKey)}</span>
                    {item.needsYou && <NeedsYouBadge count={needsYouCount} />}
                  </Link>
                </li>
              );
            })}
            <li>
              <AssistantNavItem />
            </li>
          </ul>
        </nav>

        <div className="mt-3 border-t border-hairline pt-2">
          {org.view && (
            <SidebarScopeTabs
              scope={scope}
              onChange={saveScope}
              panelId={panelId}
              teamName={org.view.org.name}
            />
          )}
        </div>

        {/* Only the sections scroll; the destinations and the profile stay put. */}
        <div
          id={panelId}
          data-testid="sidebar-sections"
          {...(org.view ? { role: "tabpanel", "aria-labelledby": `sidebar-scope-${scope}` } : {})}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3 [scrollbar-width:thin]"
        >
          {scope === "team" && org.view ? (
            <SidebarTeam
              view={org.view}
              members={org.members}
              loading={org.membersLoading}
              failed={org.membersFailed}
              retry={org.retryMembers}
            />
          ) : (
            <>
              <SidebarAgenda />
              <SidebarAccountsV3 />
            </>
          )}
        </div>

        <SidebarProfile org={org.view} members={org.members} />
      </div>
    </aside>
  );
}
