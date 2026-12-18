"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "../../lib/auth";
import { TODAY_HOME } from "../../lib/home";
import { useT } from "../../lib/i18n";
import { isApplePlatform } from "../../lib/platform";
import { isNavItemActive, PLAN_USAGE_HREF, shellV3Nav } from "../../lib/shell-v3";
import { userInitials } from "../bottom-tabs";
import { Icon, Icons } from "../icons";
import NotificationBell from "../notification-bell";
import { Kbd } from "../ui/kbd";
import AccountChip from "./account-chip";
import { AssistantNavItem } from "./assistant-toggle";
import { NeedsYouBadge } from "./needs-you-badge";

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
 * The SHELL_V3 sidebar (shell-ia.md §5.1, wire W1), from 840px:
 *
 *   [K] Klorn              🔔 ✦
 *   [ Search or ask…   Ctrl K ]
 *   ● Today            4        ← the one number badge
 *     Mail
 *     Calendar
 *     Assistant      Ctrl J   ← opens the right panel
 *     (Files)
 *   (flex)
 *   ⚠ Work needs sign-in       ← only while one does
 *   [W N G] 3 accounts
 *   (◯) Kim Y.                 ← Settings · Plan & usage · Admin* · Help · Sign out
 *
 * Assistant is a row that toggles the right panel (not a page); no Approvals / Briefing /
 * Activity (Today and the bell), no Admin row (the account menu).
 */
export default function SidebarV3({ needsYouCount }: { needsYouCount: number | null }) {
  const pathname = usePathname();
  const { t } = useT();
  const { user, logout } = useAuth();
  const items = shellV3Nav(user);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  if (!user) return null;
  const initials = userInitials(user);
  const menuLink =
    "focus-ring mx-1 flex min-h-9 items-center rounded-chip px-3 text-role-body text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:min-h-11";

  return (
    <aside
      data-testid="sidebar"
      data-shell-v3=""
      aria-label={t("shellV3.nav.sidebar")}
      className="hidden shell-wide:block w-[calc(220px+env(safe-area-inset-left))] lg:w-[calc(240px+env(safe-area-inset-left))] h-dvh shrink-0 sticky top-0"
    >
      <div className="relative flex h-full flex-col overflow-hidden bg-surface-shell pt-safe pb-safe pl-safe">
        <div className="flex items-center justify-between gap-1 px-3 py-3">
          <Link
            href={TODAY_HOME}
            aria-label={t("nav.v2.openToday")}
            className="focus-ring flex items-center gap-2 rounded-chip px-1 py-1 text-role-label font-semibold text-ink pointer-coarse:min-h-11"
          >
            <img src="/brand/mark.svg?v=matte2" alt="" className="h-7 w-7" />
            <span className="text-role-label leading-none tracking-tight">Klorn</span>
          </Link>
          <div className="flex items-center gap-0.5">
            <NotificationBell userId={user.id} centerV3 needsYouCount={needsYouCount} />
          </div>
        </div>

        {/* Discoverable palette for pointer users (Linear / Slack pattern). */}
        <div className="px-2 pb-2">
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
                    <Icon icon={Icons[item.icon]} size={16} />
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

        <div aria-hidden="true" className="flex-1" />

        <AccountChip />

        <div className="border-t border-hairline p-2" ref={menuRef}>
          <div className="relative">
            <button
              ref={menuButtonRef}
              type="button"
              aria-haspopup="true"
              aria-expanded={menuOpen}
              aria-controls={menuOpen ? menuId : undefined}
              onClick={() => setMenuOpen((open) => !open)}
              className="focus-ring flex w-full items-center gap-2.5 rounded-control px-2 py-2 text-left hover:bg-hover"
            >
              <span
                aria-hidden="true"
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-solid text-role-caption font-bold text-accent-solid-ink"
              >
                {initials || "?"}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-role-label font-medium text-ink">
                  {user.name || user.email}
                </span>
                {user.name && (
                  <span className="block truncate text-role-caption text-ink-3">{user.email}</span>
                )}
              </span>
              <Icon icon={Icons.expand} size={16} className="text-ink-3" />
            </button>
            {menuOpen && (
              <div
                id={menuId}
                className="absolute bottom-full left-0 right-0 z-50 mb-1 rounded-control border border-hairline bg-surface-panel py-1 shadow-menu"
              >
                <Link href="/settings" onClick={() => setMenuOpen(false)} className={menuLink}>
                  {t("settings.title")}
                </Link>
                <Link
                  href={PLAN_USAGE_HREF}
                  onClick={() => setMenuOpen(false)}
                  className={menuLink}
                >
                  {t("shellV3.menu.planUsage")}
                </Link>
                {user.role === "ADMIN" && (
                  <Link href="/admin" onClick={() => setMenuOpen(false)} className={menuLink}>
                    {t("nav.admin")}
                  </Link>
                )}
                <a
                  href="https://klorn.ai/blog/"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setMenuOpen(false)}
                  className={menuLink}
                >
                  {t("shellV3.menu.help")}
                </a>
                <div className="my-1 border-t border-hairline" />
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    logout();
                  }}
                  className={`${menuLink} w-[calc(100%-0.5rem)] text-left text-state-danger-ink`}
                >
                  {t("nav.logout")}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
