"use client";

import "../../app/people-home.css";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useAuth } from "../../lib/auth";
import { homePath, TODAY_HOME } from "../../lib/home";
import { useT } from "../../lib/i18n";
import { isFullScreenReader } from "../../lib/mail-routes";
import { fourStatesOn } from "../../lib/mail-state";
import { isApplePlatform } from "../../lib/platform";
import { RAIL_UP_QUERY } from "../../lib/shell-breakpoints";
import { isNavItemActive, type ShellNavItem, shellV3Nav } from "../../lib/shell-v3";
import { useMediaQuery } from "../../lib/use-media-query";
import GoogleReconnectBanner from "../google-reconnect-banner";
import { Icon, Icons } from "../icons";
import IosInstallHint from "../ios-install-hint";
import NotificationBell from "../notification-bell";
import PhoneHeaderActions from "../phone-header-actions";
import PushOnboardingBanner from "../push-onboarding-banner";
import BottomTabsV3 from "../shell-v3/bottom-tabs-v3";
import { navTone } from "../shell-v3/nav-tone";
import { NeedsYouBadge } from "../shell-v3/needs-you-badge";
import { RightPanelProvider, RightPanelSlot } from "../shell-v3/right-panel";
import { useTitleBadge } from "../shell-v3/use-title-badge";
import { Kbd } from "../ui/kbd";
import WindowsUpdateLine from "../windows-update-line";
import { AccountMenu } from "./account-menu";
import { FrameLight } from "./frame-light";
import { useLiquidGlass } from "./liquid-glass";
import { PeopleProvider, usePeopleHome } from "./people-context";
import { PeopleStrip } from "./people-strip";

/** Opens the command palette through its own hotkey entry (Ctrl/⌘+K). */
function openPalette() {
  const apple = isApplePlatform();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: apple, ctrlKey: !apple }));
}

/** Files lives in the account menu: the bar keeps three places. */
const barItems = (items: ShellNavItem[]) => items.filter((item) => item.icon !== "files");

function TopBar({ needsYouCount }: { needsYouCount: number | null }) {
  const { t } = useT();
  const { user } = useAuth();
  const pathname = usePathname();
  // One bell per page: below 600px this bar is hidden and the phone header's runs.
  const shown = useMediaQuery(RAIL_UP_QUERY);
  if (!user) return null;
  return (
    <header className="ph-bar">
      <Link href={TODAY_HOME} aria-label={t("nav.v2.openToday")} className="ph-logo focus-ring">
        <img src="/brand/mark.svg?v=matte2" alt="" className="size-8" />
      </Link>
      <button
        type="button"
        onClick={openPalette}
        data-testid="search-or-ask"
        className="ph-search focus-ring"
      >
        <Icon icon={Icons.search} size={20} />
        <span className="min-w-0 flex-1 truncate">{t("shellV3.searchOrAsk")}</span>
        <Kbd keys="mod+k" />
      </button>
      <nav aria-label={t("shellV3.nav.label")} className="ph-nav">
        {barItems(shellV3Nav(user)).map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isNavItemActive(pathname, item) ? "page" : undefined}
            className="ph-nav-item focus-ring"
          >
            <Icon icon={Icons[item.icon]} size={20} className={navTone(item.icon)} />
            <span>
              {t(
                item.icon === "mail" && !fourStatesOn(user) ? "peopleHome.nav.mail" : item.labelKey,
              )}
            </span>
            {item.needsYou && <NeedsYouBadge count={needsYouCount} />}
          </Link>
        ))}
      </nav>
      <div className="ph-bell">
        {shown ? (
          <NotificationBell userId={user.id} centerV3 needsYouCount={needsYouCount} />
        ) : (
          <div aria-hidden="true" className="size-9" />
        )}
      </div>
      <AccountMenu />
    </header>
  );
}

const MAIN_CLEARANCE =
  "[--main-clear:calc(62px+env(safe-area-inset-bottom))] rail:[--main-clear:env(safe-area-inset-bottom)] pb-(--main-clear) max-rail:scroll-pb-[calc(62px+env(safe-area-inset-bottom))]";
const READER_CLEARANCE = "[--main-clear:env(safe-area-inset-bottom)] pb-(--main-clear)";

const isCalendar = (pathname: string) => pathname.startsWith("/calendar");

/** Where the strip shows: whole on Home, low on Mail and Calendar, not elsewhere. */
function stripFor(pathname: string): "full" | "compact" | null {
  if (pathname === TODAY_HOME) return "full";
  const low = ["/email", "/calendar"].some((r) => pathname === r || pathname.startsWith(`${r}/`));
  return low ? "compact" : null;
}

/**
 * The PEOPLE_HOME app shell (founder design v10): one top bar on deep blue, the
 * people strip under it, and every page on one white sheet. The Assistant panel
 * (Ctrl/⌘+J), the bell and the one number badge are SHELL_V3's own. Rendered by
 * AppShell only while `peopleHomeOn(user)`; otherwise ShellV3 is unchanged.
 */
export default function PeopleShell(props: { sectionLabel: string; children: ReactNode }) {
  const pathname = usePathname();
  const people = stripFor(pathname);
  // Mail with the four states shows who waits in its own list: no row of faces above it.
  const states = fourStatesOn(useAuth().user) && !isCalendar(pathname);
  const strip = people === "compact" && states ? null : people;
  return (
    <RightPanelProvider>
      <PeopleProvider active={people !== null}>
        <Frame {...props} strip={strip} />
      </PeopleProvider>
    </RightPanelProvider>
  );
}

function Frame({
  sectionLabel,
  strip,
  children,
}: {
  sectionLabel: string;
  strip: "full" | "compact" | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const { user } = useAuth();
  const count = usePeopleHome()?.needsYouCount ?? null;
  useTitleBadge(count);
  useLiquidGlass(user?.liquidGlass === true);
  const phoneReader = isFullScreenReader(pathname, user);

  return (
    <div
      className="ph-frame h-dvh"
      data-people-home=""
      data-strip={strip ?? "none"}
      data-reader={phoneReader || undefined}
    >
      <FrameLight />
      <TopBar needsYouCount={count} />
      <div className="ph-phone-bar" data-testid="phone-header">
        <img src="/brand/mark.svg?v=matte2" alt="" className="size-7" />
        <span className="sr-only" data-testid="mobile-section-label">
          {sectionLabel}
        </span>
        <PhoneHeaderActions parked={phoneReader} centerV3 needsYouCount={count} />
      </div>
      {strip && <PeopleStrip compact={strip === "compact"} />}
      <div className="ph-sheet">
        <span aria-hidden="true" className="ph-pointer" />
        <div className="ph-sheet-in">
          <WindowsUpdateLine />
          <div className="flex min-h-0 flex-1">
            <RightPanelSlot>
              <main
                id="main"
                tabIndex={-1}
                className={`scroll-stable relative h-full min-w-0 flex-1 overflow-y-auto focus:outline-none ${
                  phoneReader ? READER_CLEARANCE : MAIN_CLEARANCE
                }`}
              >
                <GoogleReconnectBanner inline />
                {user && (pathname === homePath(user) || pathname.startsWith("/settings")) && (
                  <>
                    <IosInstallHint />
                    <PushOnboardingBanner inline />
                  </>
                )}
                {children}
              </main>
            </RightPanelSlot>
          </div>
        </div>
      </div>
      <BottomTabsV3 needsYouCount={count} />
    </div>
  );
}
