import type { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { lazy, Suspense, useEffect, useRef } from "react";
import { persistOptions } from "../api/query-client";
import { SessionProvider, useSession } from "../auth/session";
import type { Locale } from "../i18n";
import { I18nProvider } from "../i18n/I18nProvider";
import { LayoutContext } from "../layout/LayoutContext";
import { Shell } from "../layout/Shell";
import type { LayoutPlan } from "../layout/size-class";
import { useLayoutPlan } from "../layout/viewport";
import { installBackButton } from "../platform/back-button";
import { installKeyboardInsets } from "../platform/keyboard";
import { isNative } from "../platform/native";
import { installTextSizeCap } from "../platform/text-size";
import { PushLayer } from "../push/PushLayer";
import { RouterProvider, useRouter } from "../router/Router";
import { formatRoute, type Route } from "../router/routes";
import { LinkRelay } from "../screens/accounts/LinkRelay";
import { CoverScreen } from "../screens/cover/CoverScreen";
import { useFirstRun } from "../screens/first-run/useFirstRun";
import { WelcomeScreen } from "../screens/login/WelcomeScreen";
import { TodayScreen } from "../screens/today/TodayScreen";
import { ReadySignal } from "../ui/ReadySignal";
import { StatusNoteHost } from "../ui/StatusNote";
import { AppBadge } from "./AppBadge";
import { AppLockGate } from "./AppLock";
import { HeldSendBar } from "./HeldSendBar";
import { QuickActionRelay } from "./QuickActionRelay";
import { ScreenBoundary } from "./ScreenBoundary";
import { ShareRelay } from "./ShareRelay";
import { Shortcuts } from "./Shortcuts";
import { Starting } from "./Starting";
import { ThemeProvider } from "./theme";
import { UpdateGate } from "./UpdateGate";
import { WidgetSync } from "./WidgetSync";

// Today, Welcome and the Flip cover are first screens and ship in the main
// chunk. Every other screen is its own chunk, loaded from the bundle on first
// use (Mail is the largest: reader, composer, sheets, sanitizer), so a cold
// start parses less. Each chunk carries its own stylesheet; anything two
// screens share lives in styles/shared.css.
const MailScreen = lazy(() =>
  import("../screens/mail/MailScreen").then((m) => ({ default: m.MailScreen })),
);
const CalendarScreen = lazy(() =>
  import("../screens/calendar/CalendarScreen").then((m) => ({ default: m.CalendarScreen })),
);
const FilesScreen = lazy(() =>
  import("../screens/files/FilesScreen").then((m) => ({ default: m.FilesScreen })),
);
const AssistantScreen = lazy(() =>
  import("../screens/assistant/AssistantScreen").then((m) => ({ default: m.AssistantScreen })),
);
const AccountsScreen = lazy(() =>
  import("../screens/accounts/AccountsScreen").then((m) => ({ default: m.AccountsScreen })),
);
const SettingsScreen = lazy(() =>
  import("../screens/settings/SettingsScreen").then((m) => ({ default: m.SettingsScreen })),
);

const FirstRun = lazy(() =>
  import("../screens/first-run/FirstRun").then((m) => ({ default: m.FirstRun })),
);

function ScreenFor({ route }: { route: Route }) {
  switch (route.name) {
    case "today":
    case "notFound":
      return <TodayScreen />;
    case "mail":
      return <MailScreen lane={route.lane} id={route.id} view={route.view} />;
    case "calendar":
      return <CalendarScreen id={route.id} />;
    case "files":
      return <FilesScreen id={route.id} />;
    case "assistant":
      return <AssistantScreen section={route.section} id={route.id} />;
    case "accounts":
      return <AccountsScreen />;
    case "settings":
      return <SettingsScreen section={route.section} />;
  }
}

function Screen({ route }: { route: Route }) {
  return (
    <ScreenBoundary resetKey={formatRoute(route)}>
      <Suspense fallback={<div className="boot" aria-busy="true" />}>
        <ScreenFor route={route} />
      </Suspense>
    </ScreenBoundary>
  );
}

let splashHidden = false;

function hideSplash() {
  if (splashHidden || !isNative()) return;
  splashHidden = true;
  void import("@capacitor/splash-screen").then(({ SplashScreen }) =>
    SplashScreen.hide({ fadeOutDuration: 160 }).catch(() => {}),
  );
}

function Root() {
  const session = useSession();
  const plan = useLayoutPlan();
  const router = useRouter();
  // Signing in during this run proves who it is: the lock waits for the next
  // cold start or a long trip away, never right after the welcome screen.
  const signedOutThisRun = useRef(false);
  if (session.status === "signedOut") signedOutThisRun.current = true;

  useEffect(() => installBackButton(router.back), [router.back]);
  useEffect(() => installKeyboardInsets(), []);
  useEffect(() => installTextSizeCap(), []);
  useEffect(() => {
    if (session.status !== "loading") hideSplash();
  }, [session.status]);

  if (session.status === "loading") return <Starting />;
  if (session.status === "signedOut") {
    return (
      <>
        <WelcomeScreen />
        <ReadySignal />
      </>
    );
  }
  return <SignedIn plan={plan} freshSignIn={signedOutThisRun.current} />;
}

function SignedIn({ plan, freshSignIn }: { plan: LayoutPlan; freshSignIn: boolean }) {
  const router = useRouter();
  const firstRun = useFirstRun();
  const signedIn = (
    <>
      <ReadySignal />
      <StatusNoteHost />
      <HeldSendBar />
      <LinkRelay />
      <AppBadge />
      <WidgetSync />
      <QuickActionRelay />
      <ShareRelay />
      <PushLayer hold={firstRun.deciding || firstRun.step !== null} />
    </>
  );
  return (
    <AppLockGate lockOnStart={!freshSignIn}>
      {plan.sizeClass === "cover" && plan.posture === "flat" ? (
        <CoverScreen />
      ) : firstRun.step ? (
        // Its account sheet needs the layout, as inside Shell.
        <LayoutContext.Provider value={plan}>
          <Suspense fallback={<div className="boot" aria-busy="true" />}>
            <FirstRun step={firstRun.step} onDone={firstRun.finish} onLeave={firstRun.leave} />
          </Suspense>
        </LayoutContext.Provider>
      ) : firstRun.deciding && freshSignIn ? (
        // Right after sign-in: no flash of the empty app before the first run.
        <div className="boot" aria-busy="true" />
      ) : (
        <Shell plan={plan}>
          <Screen route={router.route} />
          {/* Inside Shell: its list sheet needs the layout. */}
          <Shortcuts />
        </Shell>
      )}
      {signedIn}
    </AppLockGate>
  );
}

export function App({
  queryClient,
  initialLocale = null,
}: {
  queryClient: QueryClient;
  /** The stored language override, read before the first render (main.tsx). */
  initialLocale?: Locale | null;
}) {
  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions("session")}>
      <ThemeProvider>
        <I18nProvider initialOverride={initialLocale}>
          <SessionProvider>
            <RouterProvider>
              <UpdateGate>
                <Root />
              </UpdateGate>
            </RouterProvider>
          </SessionProvider>
        </I18nProvider>
      </ThemeProvider>
    </PersistQueryClientProvider>
  );
}
