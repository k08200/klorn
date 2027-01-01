"use client";

import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuth } from "../lib/auth";
import { homePath, landingStep, TODAY_HOME, takeLegacyLanding } from "../lib/home";
import { useT } from "../lib/i18n";
import { isFullScreenReader } from "../lib/mail-routes";
import { peopleHomeOn } from "../lib/people-home-flag";
import { shellV3On } from "../lib/shell-v3";
import AssistantDock from "./assistant-dock";
import BottomTabs from "./bottom-tabs";
import IosInstallHint from "./ios-install-hint";
import NavRail from "./nav-rail";
import PhoneHeaderActions from "./phone-header-actions";
import PushOnboardingBanner from "./push-onboarding-banner";
import ShellSkeleton from "./shell-skeleton";
import ShellV3 from "./shell-v3/shell-v3";
import Sidebar from "./sidebar";
import TimeZonePrompt from "./time-zone-prompt";
import WindowsUpdateLine from "./windows-update-line";

function PeopleShellLoading() {
  const { t } = useT();
  return <ShellSkeleton label={t("common.loading")} />;
}

// PEOPLE_HOME: its own chunk and stylesheet, never loaded while the flag is off.
const PeopleShell = dynamic(() => import("./people-home/people-shell"), {
  ssr: false,
  loading: PeopleShellLoading,
});

const NO_SIDEBAR_ROUTES = [
  "/",
  "/login",
  "/auth/callback",
  "/reset-password",
  "/verify-email",
  "/privacy",
  "/terms",
  "/early-access",
  "/playground",
  // Quick Ask: the Windows shell's small Ask window, chrome-free.
  "/assistant/quick",
];

const APP_SHELL_ROUTES = [
  "/admin",
  "/assistant",
  "/billing",
  "/briefing",
  "/calendar",
  "/chat",
  "/code",
  "/email",
  "/files",
  "/graph",
  "/inbox",
  "/settings",
  "/today",
  "/usage",
];

const DOCKLESS_ROUTES = ["/chat", "/assistant"];

/**
 * Bottom padding for <main>, the one scroll container every app page lives in
 * (design detail pass W7). With the assistant button showing, the last row
 * must scroll clear of it: 72px (48px button + its offset + a gap) plus the
 * home-indicator inset — below 600px on top of the 62px tab bar. The phone
 * floor of 152px covers the flag-off button, which sits at a fixed 96px
 * (96 + 48 + 8). The clearance is published as `--main-clear` so a page that
 * scrolls its own panes (the mail split) can run them to the bottom edge and
 * put the clearance inside each pane instead — otherwise the padding shows
 * as a strip of <main>'s background under the panes (globals.css,
 * .mail-split).
 */
const DOCK_CLEARANCE =
  "[--main-clear:max(calc(62px+72px+env(safe-area-inset-bottom)),152px)] rail:[--main-clear:calc(72px+env(safe-area-inset-bottom))] pb-(--main-clear)";
const DOCKLESS_CLEARANCE =
  "[--main-clear:calc(62px+env(safe-area-inset-bottom))] rail:[--main-clear:env(safe-area-inset-bottom)] pb-(--main-clear)";

/**
 * The same clearances as scroll padding, so a control scrolled into view on
 * focus is not left under what covers the end of <main> (WCAG 2.4.11): the
 * bottom tab bar below 600px, and the assistant button (bottom right, where
 * a row's "More actions" button sits) wherever it shows.
 */
const DOCK_SCROLL_PADDING =
  "scroll-pb-[max(calc(62px+72px+env(safe-area-inset-bottom)),152px)] rail:scroll-pb-[calc(72px+env(safe-area-inset-bottom))]";
const DOCKLESS_SCROLL_PADDING = "max-rail:scroll-pb-[calc(62px+env(safe-area-inset-bottom))]";

/**
 * The phone reader is full screen (mobile redesign PR3, MB1): no tab bar, no
 * floating assistant button, no phone header; its own action bar sits on the
 * bottom edge and pads its own end (reader-v2.tsx), so <main> keeps only the
 * home-indicator inset below 600px. From 600px it is the dock's clearance.
 */
const READER_CLEARANCE =
  "[--main-clear:env(safe-area-inset-bottom)] rail:[--main-clear:calc(72px+env(safe-area-inset-bottom))] pb-(--main-clear)";
const READER_SCROLL_PADDING =
  "scroll-pb-[calc(76px+env(safe-area-inset-bottom))] rail:scroll-pb-[calc(72px+env(safe-area-inset-bottom))]";

/** TIME_ZONE_TRAVEL_PROMPT's card above a v3 page; it renders nothing while the flag is off. */
function withTimeZonePrompt(children: React.ReactNode): React.ReactNode {
  return (
    <>
      <TimeZonePrompt />
      {children}
    </>
  );
}

function isAppShellRoute(pathname: string): boolean {
  return APP_SHELL_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

// Returns an i18n key — the component resolves it via t(). `unified` is the
// UNIFIED_HOME vocabulary: the approvals page is "Approvals", not a queue.
function currentSectionLabelKey(pathname: string, unified: boolean): string {
  if (pathname === "/today") return "nav.v2.today";
  if (pathname === "/today/checklist") return "checklist.name";
  if (pathname === "/assistant" || pathname.startsWith("/assistant/")) return "nav.assistant";
  if (pathname === "/inbox" || pathname.startsWith("/inbox/")) {
    return unified ? "nav.v2.approvals" : "nav.decisionQueue";
  }
  if (pathname === "/graph" || pathname.startsWith("/graph/")) return "nav.graph";
  if (pathname === "/code") return "codeCopy.title";
  if (pathname === "/email" || pathname.startsWith("/email/")) return "nav.mail";
  if (pathname === "/calendar" || pathname.startsWith("/calendar/")) return "nav.calendar";
  if (pathname === "/files" || pathname.startsWith("/files/")) return "nav.files";
  if (pathname === "/briefing" || pathname.startsWith("/briefing/")) return "nav.briefing";
  if (pathname === "/chat" || pathname.startsWith("/chat/")) return "nav.assistant";
  if (pathname === "/billing" || pathname.startsWith("/billing/")) return "nav.billing";
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return "nav.admin";
  if (pathname.startsWith("/settings")) return "settings.title";
  return "nav.workspace";
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { t } = useT();
  const { user, loading } = useAuth();
  const router = useRouter();

  // UNIFIED_HOME: a visitor the root redirect (or the native sign-in) sent to
  // the legacy home before the server had answered is moved on to Today once
  // it has. Only a marked landing moves — opening /inbox on purpose does not,
  // and the mark is dropped as soon as the visitor is on any other route
  // (see landingStep).
  const unifiedHome = user?.unifiedHome === true;
  const userLoaded = user !== null;
  useEffect(() => {
    const step = landingStep(pathname, userLoaded);
    if (step === "wait") return;
    const moves = step === "resolve" && unifiedHome;
    if (takeLegacyLanding(moves) && moves) router.replace(TODAY_HOME);
  }, [userLoaded, unifiedHome, pathname, router]);

  const showDock = !DOCKLESS_ROUTES.some((route) => pathname.startsWith(route));
  const showSidebar = !NO_SIDEBAR_ROUTES.includes(pathname) && isAppShellRoute(pathname);
  const sectionLabel = t(currentSectionLabelKey(pathname, user?.unifiedHome === true));
  const phoneReader = isFullScreenReader(pathname, user);
  const clearance = phoneReader
    ? `${READER_CLEARANCE} ${READER_SCROLL_PADDING}`
    : showDock
      ? `${DOCK_CLEARANCE} ${DOCK_SCROLL_PADDING}`
      : `${DOCKLESS_CLEARANCE} ${DOCKLESS_SCROLL_PADDING}`;

  if (!showSidebar) {
    return <>{children}</>;
  }

  if (loading) {
    return <ShellSkeleton label={t("appShell.checkingSession")} />;
  }

  if (!user) {
    return <>{children}</>;
  }

  // PEOPLE_HOME (on top of SHELL_V3): the people-first home and its frame.
  if (peopleHomeOn(user)) {
    return <PeopleShell sectionLabel={sectionLabel}>{withTimeZonePrompt(children)}</PeopleShell>;
  }
  // SHELL_V3 (shell-ia.md §3, §5.1): Today · Mail · Calendar, the Assistant
  // as a right panel, the bell's For you / Activity. Off: everything below,
  // unchanged.
  if (shellV3On(user)) {
    return <ShellV3 sectionLabel={sectionLabel}>{withTimeZonePrompt(children)}</ShellV3>;
  }

  return (
    <div className="glass-workspace flex h-dvh overflow-hidden bg-surface-panel text-ink">
      {/* The skip link is rendered once for every route by the root layout
          (components/skip-link.tsx); it jumps past the sidebar to #main. */}
      {/* Device classes: bottom tabs below 600px, the rail from 600px, the
          sidebar from 840px (globals.css, --breakpoint-rail / -wide). */}
      <NavRail />
      <Sidebar />
      <div className="relative flex-1 flex flex-col min-w-0 overflow-hidden pr-safe">
        {/* Phone header (below 600px) — pt-safe respects iPhone notch in PWA.
            The bottom tab bar, plus the bell and the account avatar here, are
            the whole phone nav. */}
        {/* Hidden, not removed, in the full-screen reader: its bell is the only one
            running below 600px, and it keeps its socket from the list to the mail. */}
        <div
          data-testid="phone-header"
          className={`${phoneReader ? "hidden" : "flex"} relative z-10 rail:hidden items-center gap-3 pl-4 pr-2 h-12 pt-safe border-b border-line bg-surface-panel/95 backdrop-blur-xl shrink-0 box-content`}
        >
          <img src="/brand/mark.svg?v=matte2" alt="" className="h-6 w-6" />
          <div className="min-w-0">
            <p className="text-role-body font-semibold leading-none text-ink">Klorn</p>
            {/* The section name is redundant with each screen's large title, so
              it's visually hidden — kept in the DOM (sr-only) for screen
              readers and the navigation e2e checks. */}
            <p className="sr-only" data-testid="mobile-section-label">
              {sectionLabel}
            </p>
          </div>
          <PhoneHeaderActions parked={phoneReader} />
        </div>
        <WindowsUpdateLine />
        <main
          id="main"
          tabIndex={-1}
          className={`scroll-stable relative z-10 flex-1 overflow-y-auto ${clearance} focus:outline-none`}
        >
          {/* Inline, so it pushes content down rather than covering it; only on
              the home screen and Settings, where installing and alerts are on-topic. */}
          {(pathname === homePath(user) || pathname.startsWith("/settings")) && (
            <>
              <IosInstallHint />
              <PushOnboardingBanner inline />
            </>
          )}
          {/* TIME_ZONE_TRAVEL_PROMPT: a pinned zone that no longer matches the
              device's (travel). Renders nothing unless the flag is on. */}
          <TimeZonePrompt />
          {children}
        </main>
        <BottomTabs />
      </div>
      {/* Global assistant — bottom-right on every app surface. The chat page
          and the whole assistant hub (W7) are the assistant already, so the
          dock stays out of the way there. */}
      {showDock && <AssistantDock unified={unifiedHome} fullScreenReader={phoneReader} />}
    </div>
  );
}
