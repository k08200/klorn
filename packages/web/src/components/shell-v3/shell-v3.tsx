"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { useAuth } from "../../lib/auth";
import { homePath } from "../../lib/home";
import { isFullScreenReader } from "../../lib/mail-routes";
import { titleWithNeedsYou } from "../../lib/shell-v3";
import IosInstallHint from "../ios-install-hint";
import PhoneHeaderActions from "../phone-header-actions";
import PushOnboardingBanner from "../push-onboarding-banner";
import BottomTabsV3 from "./bottom-tabs-v3";
import NavRailV3 from "./nav-rail-v3";
import { RightPanelProvider, RightPanelSlot } from "./right-panel";
import SidebarV3 from "./sidebar-v3";
import { useNeedsYou } from "./use-needs-you";

/**
 * Bottom clearance for <main> without the floating dock (SHELL_V3 retires it:
 * the Assistant is the right panel, and the phone's Assistant tab). Below
 * 600px only the 62px tab bar and the home indicator; from 600px the
 * home-indicator inset. Published as `--main-clear` like the legacy shell, so
 * the mail split keeps running its panes to the bottom edge.
 */
const CLEARANCE =
  "[--main-clear:calc(62px+env(safe-area-inset-bottom))] rail:[--main-clear:env(safe-area-inset-bottom)] pb-(--main-clear) max-rail:scroll-pb-[calc(62px+env(safe-area-inset-bottom))]";
const READER_CLEARANCE =
  "[--main-clear:env(safe-area-inset-bottom)] rail:[--main-clear:env(safe-area-inset-bottom)] pb-(--main-clear)";

/**
 * Keeps the needs-you count in front of the tab title — `(4) Today — Klorn`
 * (shell-ia.md §5.1) — across route changes, which rewrite <title>.
 */
function useTitleBadge(count: number | null) {
  useEffect(() => {
    const apply = () => {
      const next = titleWithNeedsYou(document.title, count);
      if (next !== document.title) document.title = next;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      document.title = titleWithNeedsYou(document.title, 0);
    };
  }, [count]);
}

/**
 * The SHELL_V3 app shell (shell-ia.md §3, §5.1): sidebar from 840px, rail
 * from 600px, bottom tabs below; the Assistant as a right panel slot
 * (Ctrl/⌘+J); the bell's For you / Activity; the one number badge. Rendered by
 * AppShell only while `user.shellV3` (on top of UNIFIED_HOME) is true — with
 * the flag off the legacy shell renders unchanged.
 */
export default function ShellV3({
  sectionLabel,
  children,
}: {
  sectionLabel: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const { user } = useAuth();
  const needsYou = useNeedsYou(user !== null);
  const count = needsYou.data?.needsYouCount ?? null;
  useTitleBadge(count);
  const phoneReader = isFullScreenReader(pathname, user);

  return (
    <RightPanelProvider>
      <div
        className="flex h-dvh overflow-hidden bg-surface-panel shell-wide:bg-surface-shell text-ink"
        data-shell-v3=""
      >
        <NavRailV3 needsYouCount={count} />
        <SidebarV3 needsYouCount={count} />
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden pr-safe bg-surface-panel shell-wide:rounded-l-card shell-wide:shadow-[0_1px_3px_rgba(10,14,20,0.06),0_8px_24px_-12px_rgba(10,14,20,0.12)] shell-wide:ring-1 shell-wide:ring-hairline">
          {/* Hidden, not removed, in the full-screen reader: its bell is the only one
              running below 600px, and it keeps its socket from the list to the mail. */}
          <div
            data-testid="phone-header"
            className={`${phoneReader ? "hidden" : "flex"} relative z-10 rail:hidden items-center gap-3 pl-4 pr-2 h-12 pt-safe border-b border-hairline bg-surface-panel/95 backdrop-blur-xl shrink-0 box-content`}
          >
            <img src="/brand/mark.svg?v=matte2" alt="" className="h-6 w-6" />
            <div className="min-w-0">
              <p className="text-role-body font-semibold leading-none text-ink">Klorn</p>
              <p className="sr-only" data-testid="mobile-section-label">
                {sectionLabel}
              </p>
            </div>
            <PhoneHeaderActions parked={phoneReader} centerV3 needsYouCount={count} />
          </div>
          <div className="flex min-h-0 flex-1">
            <RightPanelSlot>
              <main
                id="main"
                tabIndex={-1}
                className={`scroll-stable relative z-10 h-full min-w-0 flex-1 overflow-y-auto ${
                  phoneReader ? READER_CLEARANCE : CLEARANCE
                } focus:outline-none`}
              >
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
          <BottomTabsV3 needsYouCount={count} />
        </div>
      </div>
    </RightPanelProvider>
  );
}
