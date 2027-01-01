"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  apiFetch,
  authTokenReady,
  clearStoredAuthToken,
  getStoredAuthToken,
  setStoredAuthToken,
} from "./api";
import { storedAttribution } from "./attribution";
import { forgetHome, homePath, LEGACY_HOME, rememberHome, signInDestination } from "./home";
import { browserSessionStorage, hasPendingHandle } from "./link-complete";
import { clearSensitiveStorage, revokeServerSession } from "./logout-cleanup";
import { fourStatesOn } from "./mail-state";
import { isNativePlatform } from "./native/capacitor";
import { socialSignInDestination, takeSocialNext } from "./social-sign-in";
import { setUserStateWords } from "./state-words";
import type { TimeZoneMode } from "./time-zone";
import { useTimeZoneAutoSync } from "./time-zone-sync";
import { trackAppOpenOnce } from "./track";
import type { SubscriptionSummary } from "./trial-ending";
import { useBillingReturn } from "./use-billing-return";

interface User {
  id: string;
  email: string;
  name: string | null;
  plan: string;
  role: string;
  // Whether the user may use paid features (active sub / trial / comped /
  // admin). Server-computed; always true while the paywall is off. Gates
  // Pro-only surfaces (e.g. the Settings subscription state).
  entitled?: boolean;
  // Whether the user may send mail they wrote themselves: paid plans, and Free
  // while the API's FREE_OWN_SEND_ENABLED is open to them. Read it through
  // maySendOwnMail (lib/own-send.ts). Undefined (older API) = not known.
  canSendOwnMail?: boolean;
  // Whether to hard-wall the app on entry (pure subscriber-only mode). Always
  // false with the usable free tier — free users get in, bounded by the free
  // daily cost cap. The client shows the full paywall only when this is true.
  paywalled?: boolean;
  // Whether the web (Stripe) checkout can complete server-side (secret key +
  // PRO price configured). When false the web paywall/subscription surfaces
  // disable their subscribe button instead of firing a checkout that 400s
  // (e.g. a native-IAP-only launch). Undefined (older API) = assume available.
  webCheckoutAvailable?: boolean;
  // The account's stored IANA zone (AutomationConfig.timezone) — the zone
  // server-side features schedule in. Never render with it directly: use
  // useDisplayTimeZone() (lib/use-time-zone.ts), which honours timezoneMode.
  timezone: string;
  // "MANUAL" = pinned in Settings; "AUTO" = no saved choice, render in the
  // device zone and sync it to `timezone`. Undefined (older API) = AUTO.
  timezoneMode?: TimeZoneMode;
  // Server-driven client flag: the API's KEYBOARD_TRIAGE (productization plan
  // P4). True turns on the hotkey registry beyond Cmd+K / B / /, the `?` sheet
  // and optimistic lane moves with undo. Undefined (older API) = off.
  keyboardTriage?: boolean;
  // Server-driven client flag: the API's MAIL_V2 (productization plan P5).
  // True renders /email as the lane-first list. Undefined (older API) = off.
  mailV2?: boolean;
  // Server-driven client flag: the API's MAIL_V3, cohort-aware (redesign
  // 2026-12, mail.md §12 W1–W4). True turns on Mail's compact rows, lane
  // switcher, reader Brief and the From / undo-send compose. Undefined = off.
  mailV3?: boolean;
  // Server-driven client flag: the API's WEB_FORWARD_ENABLED. True lists the
  // Forward key in Settings; the button follows each mail's `canForward`.
  // Undefined (older API) = off.
  webForward?: boolean;
  // Server-driven client flag: the API's UNIFIED_HOME (productization plan
  // P6). True makes Today (/today) the home and switches the nav to Today ·
  // Mail · Calendar · Assistant. Undefined (older API) = off.
  unifiedHome?: boolean;
  // Server-driven client flag: the API's SHELL_V3 (shell-ia.md §3), only ever
  // true on top of UNIFIED_HOME. True renders the v3 shell: Today · Mail ·
  // Calendar, the Assistant panel (Ctrl/⌘+J), the bell's For you / Activity.
  // Undefined (older API) = off.
  shellV3?: boolean;
  // Server-driven client flag: the API's PEOPLE_HOME, only ever true on top of
  // SHELL_V3. True renders the people-first home and its frame
  // (components/people-home). Undefined (older API) = off.
  peopleHome?: boolean;
  // Server-driven client flag: the API's FOUR_STATES_ENABLED. Read through
  // fourStatesOn (lib/mail-state.ts). Undefined (older API) = off.
  fourStates?: boolean;
  // Server-driven client flag: the API's LIQUID_GLASS, only ever true on top of
  // PEOPLE_HOME. Looks only (app/liquid.css). Undefined (older API) = off.
  liquidGlass?: boolean;
  // Server-driven client flag: the API's FAILED_SEND_KEPT_ENABLED. True shows a
  // mail that could not be sent on Home. Undefined (older API) = off.
  failedSendKept?: boolean;
  // Server-driven client flag: the API's PROFILE_PHOTOS_ENABLED,
  // for people of a company on the team plan. True shows Settings → Profile photo and asks for
  // senders' photos. Undefined (older API) = off.
  profilePhotos?: boolean;
  // Server-driven client flag: the API's ONBOARDING_V2 (productization plan
  // P8). True renders /onboarding as the multi-provider first run. Undefined
  // (older API) = off.
  onboardingV2?: boolean;
  // Server-driven client flag (productization plan P12, FD-7): true while the
  // drive and at least one of its sources are on. Shows the Files tab and
  // Today's recent files. Undefined (older API) = off.
  files?: boolean;
  // Server-driven client flag: the API's TEAM_MODE_ENABLED (P12). True offers
  // "When is everyone free?" to a user with a saved team. Undefined = off.
  teamMode?: boolean;
  // Server-driven client flag: the API's SMART_ACTIONS_ENABLED, cohort-aware.
  // True shows "Draft reply" / "Add to calendar" on the briefing picks and in
  // the mail reader. Undefined (older API) = off.
  smartActions?: boolean;
  // Server-driven client flag: the API's DUE_DIGEST, cohort-aware. True shows
  // Today's "Due soon" group. Undefined (older API) = off.
  dueDigest?: boolean;
  /**
   * Server-driven client flag (DUE_HORIZON, cohort-aware): with MAIL_V3 the
   * mail rows show their D-n chip and the reader its deadline line.
   */
  dueHorizon?: boolean;
  // Server-driven client flag: the API's VAULT_EXPORT_ENABLED, cohort-aware.
  // True offers "Export as markdown" in Settings → Data. Undefined = off.
  vaultExport?: boolean;
  // Server-driven client flag: the API's RULES_DSL_ENABLED, cohort-aware.
  // True shows "Rules as text" in Settings → Lanes. Undefined = off.
  rulesDsl?: boolean;
  // Server-driven client flags: the API's MAIL_CLEANUP_ENABLED and
  // MAIL_SPAM_ACTIONS_ENABLED, cohort-aware. True shows the clean-up actions
  // (and Report spam / Not spam). Undefined (older API) = off.
  mailCleanup?: boolean;
  mailSpamActions?: boolean;
  // Server-driven client flag: the API's SENDER_BLOCK_ENABLED (with the two
  // above), cohort-aware. True shows "Block sender…" and Settings → Blocked
  // senders. Undefined (older API) = off.
  senderBlock?: boolean;
  // Server-driven client flag: the API's MAIL_AUTO_TIDY_ENABLED, cohort-aware.
  // True shows auto-delete in Settings, Home and Mail. Undefined = off.
  mailAutoTidy?: boolean;
  // Server-driven client flag: Klorn may have a line of its own about an open
  // mail (GET /api/email/:id/notes). Undefined (older API) = off.
  mailNotes?: boolean;
  // Server-driven client flag: the API's COUPON_KEEP_ENABLED, cohort-aware. True
  // shows the kept coupons on Home. Undefined (older API) = off.
  couponKeep?: boolean;
  // Server-driven client flag: the API's CHECKLIST_ENABLED, cohort-aware. True
  // shows the checklist. Undefined (older API) = off.
  checklist?: boolean;
  // Server-driven client flag: the API's BILL_COMPARE_ENABLED, cohort-aware. True
  // shows bills higher than usual on Home. Undefined (older API) = off.
  billCompare?: boolean;
  // Server-driven client flag: the API's MAIL_CLEANUP_ENABLED and
  // LIST_UNSUBSCRIBE_ALL_PROVIDERS, cohort-aware (PR5). True confirms an
  // unsubscribe in a sheet with "also archive existing mail", and offers the
  // Subscriptions multi-select. Undefined (older API) = off.
  unsubscribeActions?: boolean;
  // Server-driven client flag: the API's SLACK_ENABLED, cohort-aware. True
  // shows the Slack panel in Settings → Integrations. Undefined = off.
  slack?: boolean;
  // Server-driven client flag: the API's KAKAO_IMPORT_ENABLED, cohort-aware.
  // True shows the KakaoTalk import panel in Settings → Integrations.
  kakaoImport?: boolean;
  // True when the import is closed to this user but they own an import: the
  // panel then shows their imports with delete only. Undefined = false.
  kakaoImportWayOut?: boolean;
  // Server-driven client flag: the API's TEAMS_ENABLED (Klorn Teams),
  // cohort-aware. True shows the organization pages in Settings → Team and the
  // invite accept page. Undefined (older API) = off.
  teams?: boolean;
  // Server-driven client flag: the API's TIME_ZONE_TRAVEL_PROMPT, cohort-aware.
  // True offers "Use device time zone" to a pinned (MANUAL) account whose
  // device reports another zone. Undefined (older API) = off.
  timeZoneTravelPrompt?: boolean;
  // The plan the user actually gets: `plan`, or a Klorn Teams seat derived
  // from membership (never written to `plan`). Undefined (older API) = `plan`.
  effectiveTier?: string;
  // The personal Paddle subscription: status, trial end, whether it renews
  // (api billing/trial-state.ts). Null when there has never been one;
  // undefined from an older API.
  subscription?: SubscriptionSummary | null;
  // The one trial of Pro without a card, while it runs: when it ends (ISO).
  proTrialEndsAt?: string | null;
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  loading: boolean;
  authError: "api_unavailable" | "session_expired" | null;
  googleConnected: boolean | null;
  /** Google was connected once and the grant is now unusable — reconnect. */
  googleNeedsReconnect: boolean;
  // Whether ANY mail source is attached (primary Google grant OR a linked/
  // IMAP inbox) — server-computed on /api/auth/me. The AuthGuard keys its
  // onboarding redirect on this, so an Apple/Naver-login user who connected
  // Naver IMAP instead of Gmail is not bounced out of the app. null = unknown.
  hasMailSource: boolean | null;
  initSync: InitSyncState;
  /** Run the primary account's sign-in sync again (the first run's retry). */
  retryInitSync: () => void;
  /** `redirectTo` omitted = the user's home (Today under UNIFIED_HOME); the same for register. */
  login: (email: string, password: string, redirectTo?: string) => Promise<void>;
  register: (email: string, password: string, name?: string, redirectTo?: string) => Promise<void>;
  loginWithToken: (token: string) => Promise<void>;
  /**
   * Re-read /api/auth/me into `user` — after a checkout, so the plan,
   * `entitled` (Settings, BYOK) and every Pro gate update without a reload.
   * A failed read keeps the current user.
   */
  refreshUser: () => Promise<void>;
  logout: () => void;
  /** Mirror a saved time zone preference into the signed-in user. */
  applyTimeZone: (zone: string, mode: TimeZoneMode) => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

type InitSyncStatus = "idle" | "syncing" | "done" | "skipped" | "failed";

interface InitSyncState {
  status: InitSyncStatus;
  calendar: number;
  contacts: number;
  emails: number;
  reason: string | null;
}

const INIT_SYNC_IDLE: InitSyncState = {
  status: "idle",
  calendar: 0,
  contacts: 0,
  emails: 0,
  reason: null,
};

interface InitSyncResponse {
  synced: boolean;
  reason?: string;
  calendar?: number;
  contacts?: number;
  emails?: number;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<"api_unavailable" | "session_expired" | null>(null);
  const [googleConnected, setGoogleConnected] = useState<boolean | null>(null);
  const [googleNeedsReconnect, setGoogleNeedsReconnect] = useState(false);
  const [hasMailSource, setHasMailSource] = useState<boolean | null>(null);
  const [initSync, setInitSync] = useState<InitSyncState>(INIT_SYNC_IDLE);
  const router = useRouter();

  const runInitialSync = useCallback((authToken: string) => {
    setInitSync((prev) => ({ ...prev, status: "syncing", reason: null }));
    apiFetch<InitSyncResponse>("/api/auth/init-sync", {
      method: "POST",
      headers: { Authorization: `Bearer ${authToken}` },
    })
      .then((data) => {
        if (!data.synced) {
          if (data.reason === "google_not_connected") {
            setGoogleConnected(false);
            setGoogleNeedsReconnect(false);
          }
          setInitSync({
            status: "skipped",
            calendar: 0,
            contacts: 0,
            emails: 0,
            reason: data.reason || "not_synced",
          });
          return;
        }
        setGoogleConnected(true);
        setHasMailSource(true);
        setInitSync({
          status: "done",
          calendar: data.calendar ?? 0,
          contacts: data.contacts ?? 0,
          emails: data.emails ?? 0,
          reason: null,
        });
      })
      .catch(() => {
        setInitSync((prev) => ({ ...prev, status: "failed", reason: "sync_failed" }));
      });
  }, []);

  // One start for every way in: /me says who is signed in, with every switch of
  // theirs. Until it answers the pages show their placeholders.
  const sessionRef = useRef(0);
  const openSession = useCallback(
    (stored: string): void => {
      const session = ++sessionRef.current;
      // Signed out or in again meanwhile: this answer is about somebody else.
      const over = () => sessionRef.current !== session;
      setToken(stored);
      setLoading(true);
      setAuthError(null);
      apiFetch<{
        user: User & {
          googleConnected?: boolean;
          googleNeedsReconnect?: boolean;
          hasAnyMailSource?: boolean;
        };
      }>(
        "/api/auth/me",
        { headers: { Authorization: `Bearer ${stored}` } },
        // This runs on EVERY route, public ones included, so a stale token
        // must not bounce a visitor off /playground. The catch below clears
        // it and AuthGuard handles the routes that need a session (#1727).
        { redirectOnSessionExpiry: false },
      )
        .then((data) => {
          if (over()) return;
          setUser(data.user);
          // UNIFIED_HOME: keep the home hint for the callers that route before
          // this answer exists (the root redirect, the native sign-in).
          rememberHome(data.user);
          setGoogleConnected(data.user.googleConnected ?? false);
          setGoogleNeedsReconnect(data.user.googleNeedsReconnect ?? false);
          // Older API without the field: fall back to googleConnected so the
          // guard behaves exactly as before this field existed.
          // A Google grant that died is an account to reconnect, not a missing one: its
          // mail is still here to read.
          setHasMailSource(
            (data.user.hasAnyMailSource ?? data.user.googleConnected ?? false) ||
              data.user.googleNeedsReconnect === true,
          );
          // Retention analytics: an authenticated session bootstrapped = the
          // user opened the app. Fires once per browser session (DAU signal).
          trackAppOpenOnce();
          // Auto-sync on app reload if Google is connected
          if (data.user.googleConnected) {
            runInitialSync(stored);
          }
        })
        .catch((err) => {
          if (over()) return;
          const isUnauthorized = err instanceof Error && err.message.startsWith("API 401:");
          if (isUnauthorized) {
            clearStoredAuthToken();
            setToken(null);
            // Only AuthGuard reads this, so a public page is unaffected; it is
            // what keeps "your session expired" on the protected routes that
            // used to get it from the redirect inside apiFetch.
            setAuthError("session_expired");
          } else {
            setAuthError("api_unavailable");
          }
        })
        .finally(() => {
          if (!over()) setLoading(false);
        });
    },
    [runInitialSync],
  );

  // Load the stored token on mount (localStorage; the Keychain in the
  // Capacitor shell, which loads asynchronously — see authTokenReady).
  useEffect(() => {
    const bootstrapSession = (): void => {
      const stored = getStoredAuthToken();
      if (stored) openSession(stored);
      else setLoading(false);
    };
    if (isNativePlatform()) {
      let alive = true;
      void authTokenReady().then(() => {
        if (alive) bootstrapSession();
      });
      return () => {
        alive = false;
      };
    }
    bootstrapSession();
    return undefined;
  }, [openSession]);

  // The answers of a password sign-in and of registering carry a short user
  // without the look the account has. It only says which page to open; the page
  // then starts as on a load, so nobody sees another look or lands elsewhere
  // than after a reload.
  const enter = useCallback(
    (newToken: string, short: User, redirectTo?: string) => {
      setStoredAuthToken(newToken);
      rememberHome(short);
      setUser(null);
      openSession(newToken);
      router.push(signInDestination(redirectTo, short));
    },
    [router, openSession],
  );

  const login = useCallback(
    async (email: string, password: string, redirectTo?: string) => {
      const data = await apiFetch<{ token: string; user: User }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      enter(data.token, data.user, redirectTo);
    },
    [enter],
  );

  const register = useCallback(
    async (email: string, password: string, name?: string, redirectTo?: string) => {
      const data = await apiFetch<{ token: string; user: User }>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          email,
          password,
          name,
          attribution: storedAttribution() ?? undefined,
        }),
      });
      enter(data.token, data.user, redirectTo);
    },
    [enter],
  );

  const loginWithToken = useCallback(
    async (newToken: string) => {
      setStoredAuthToken(newToken);
      setToken(newToken);
      let connected = false;
      let home = LEGACY_HOME;
      try {
        const data = await apiFetch<{
          user: User & { googleConnected?: boolean; hasAnyMailSource?: boolean };
        }>("/api/auth/me", {
          headers: { Authorization: `Bearer ${newToken}` },
        });
        setUser(data.user);
        setAuthError(null);
        rememberHome(data.user);
        home = homePath(data.user);
        connected = data.user.googleConnected ?? false;
        setGoogleConnected(connected);
        setHasMailSource(data.user.hasAnyMailSource ?? connected);
      } catch (err) {
        // biome-ignore lint/suspicious/noConsole: critical auth failure, always log
        console.error("[auth] loginWithToken: /api/auth/me FAILED", err);
        throw err;
      }

      // A social sign-in cannot carry /login's `?next=` through the provider
      // round trip: the login page kept it in this tab (lib/social-sign-in.ts),
      // and an account link waiting here for a session (/link/complete kept
      // its handle) is resumed first.
      const storage = browserSessionStorage();
      const now = Date.now();
      const next = takeSocialNext(storage, now);
      const resumeLink = hasPendingHandle(storage, now);
      // Login is identity-only (incremental auth): a fresh Google sign-in has
      // no Gmail/Calendar grant yet, so syncing would just 403. Those users go
      // to onboarding's Connect step (instead of bouncing /inbox → AuthGuard →
      // /onboarding) unless `next` opens without a mailbox, like /billing.
      if (connected) runInitialSync(newToken);
      window.location.href = socialSignInDestination({
        next,
        mailConnected: connected,
        home,
        resumeLink,
      });
    },
    [runInitialSync],
  );

  const refreshUser = useCallback(async () => {
    const current = getStoredAuthToken();
    if (!current) return;
    try {
      const data = await apiFetch<{ user: User }>(
        "/api/auth/me",
        { headers: { Authorization: `Bearer ${current}` } },
        { redirectOnSessionExpiry: false },
      );
      setUser(data.user);
      rememberHome(data.user);
    } catch (err) {
      // biome-ignore lint/suspicious/noConsole: a stale plan is visible to the user; keep a trace
      console.warn("[auth] refreshUser: /api/auth/me failed", err);
    }
  }, []);

  // Back from a checkout or portal the system browser had (Tauri shell): the
  // plan may have changed there, so every Pro gate rereads it.
  useBillingReturn(() => void refreshUser());

  const retryInitSync = useCallback(() => {
    if (token) runInitialSync(token);
  }, [token, runInitialSync]);

  const logout = useCallback(() => {
    // Order matters: revoke server-side BEFORE clearing the token (the call
    // needs it), then wipe secrets from browser storage (CASA 2.2.1 / 6.6.1).
    // In the Capacitor shell the device's push token is unregistered first,
    // with the same session, and only then is the session revoked.
    if (isNativePlatform()) {
      const session = getStoredAuthToken();
      void import("./native/native-push")
        .then((m) => m.forgetNativePushToken(session))
        .catch((err) => console.warn("[PUSH-DEVICE] unregister on sign-out failed:", err))
        .finally(() => revokeServerSession(session));
    } else {
      revokeServerSession();
    }
    clearStoredAuthToken();
    clearSensitiveStorage();
    // UNIFIED_HOME: the home hint belongs to the session that is ending.
    forgetHome();
    sessionRef.current += 1;
    setLoading(false);
    setToken(null);
    setUser(null);
    setAuthError(null);
    setGoogleConnected(null);
    setHasMailSource(null);
    setInitSync(INIT_SYNC_IDLE);
    router.push("/login");
  }, [router]);

  const applyTimeZone = useCallback((zone: string, mode: TimeZoneMode) => {
    setUser((current) => (current ? { ...current, timezone: zone, timezoneMode: mode } : current));
  }, []);
  useTimeZoneAutoSync(user, applyTimeZone);

  useEffect(() => {
    setUserStateWords(user ? fourStatesOn(user) : null);
  }, [user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading,
        authError,
        googleConnected,
        googleNeedsReconnect,
        hasMailSource,
        initSync,
        retryInitSync,
        login,
        register,
        loginWithToken,
        refreshUser,
        logout,
        applyTimeZone,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
