// Auth-shaped flows must ask isNativeShell(), never isNativePlatform() — the
// Capacitor-only test answers "no" inside the Tauri wrapper. capacitor.ts is
// deliberately NOT called here (./native/deep-links uses it internally only
// for its default argument, which this file never relies on).
import { linkRelayQuery, NATIVE_OAUTH_SCHEME } from "./native/deep-links";
import { isNativeShell, openExternal, shellKind } from "./native/shell";
import { safeHttpsUrl } from "./safe-path";
import { noteTasteRefusal } from "./taste-notice";
import { activeUiLocale } from "./ui-locale";
import { trackWrite } from "./writes-in-flight";

// Keep SSR and client in sync: both must resolve to the same string so React
// hydration does not mismatch (e.g. an <a href> rendered on the server must
// equal the one rendered on the client). The previous SSR fallback was
// http://localhost:8000 while the client used :3001, which produced visible
// hydration warnings and broken Google OAuth links in local dev.
function resolveApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
  if (typeof window !== "undefined") {
    return `http://${window.location.hostname || "localhost"}:3001`;
  }
  return "http://localhost:3001";
}

export const API_BASE = resolveApiBase();

export const AUTH_TOKEN_KEY = "klorn-token";
const LEGACY_KEY_PREFIX = "ev" + "e";
const LEGACY_AUTH_TOKEN_KEY = `${LEGACY_KEY_PREFIX}-token`;

// ─── Native token storage (Capacitor shell) ─────────────────────────────────
// Inside the Capacitor shell the token lives in the Keychain/Keystore
// (native/secure-token.ts), mirrored here in memory because every reader below
// is synchronous. Outside that shell (the plain web, the Tauri shell) or when
// secure storage cannot load, localStorage stays the store, exactly as before.
// Readers that run at launch await authTokenReady() first.
//
// Failure handling, so a session never comes back after sign-out and a newer
// session is never replaced by an older one:
//   - a failed Keychain WRITE keeps the new token in localStorage, which wins
//     on the next launch (native/token-migration.ts) and moves back in;
//   - a failed Keychain CLEAR leaves a marker; the next launch removes the
//     Keychain item before reading anything.
let nativeToken: string | null | undefined;
let nativeTokenLoad: Promise<void> | null = null;
let nativeTokenLoaded = false;
/** A set/clear ran before the Keychain load settled: it wins over the loaded value. */
let writtenBeforeLoad = false;
let secureStorageFailed = false;
let nativeTokenWrite: Promise<void> = Promise.resolve();
const TOKEN_CLEARED_KEY = "klorn-token-cleared";

function inSecureTokenMode(): boolean {
  return typeof window !== "undefined" && shellKind() === "capacitor" && !secureStorageFailed;
}

function readLocalAuthToken(): string | null {
  return localStorage.getItem(AUTH_TOKEN_KEY) ?? localStorage.getItem(LEGACY_AUTH_TOKEN_KEY);
}

function clearLocalAuthToken(): void {
  localStorage.removeItem(AUTH_TOKEN_KEY);
  localStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
}

/**
 * Resolves once the stored token can be read. Immediate on the web; in the
 * Capacitor shell it loads the Keychain item (moving a localStorage copy in).
 * Never rejects: if secure storage fails the localStorage behaviour stays.
 */
export function authTokenReady(): Promise<void> {
  if (!inSecureTokenMode() && !nativeTokenLoad) return Promise.resolve();
  nativeTokenLoad ??= import("./native/secure-token")
    .then((m) =>
      m.loadSecureToken({
        local: readLocalAuthToken(),
        cleared: localStorage.getItem(TOKEN_CLEARED_KEY) !== null,
        clearLocal: clearLocalAuthToken,
        clearMarker: () => localStorage.removeItem(TOKEN_CLEARED_KEY),
      }),
    )
    .then((token) => {
      if (!writtenBeforeLoad) nativeToken = token;
    })
    .catch((err) => {
      console.error("[AUTH] Secure token storage unavailable; using localStorage:", err);
      secureStorageFailed = true;
      // A sign-in made meanwhile lives only in memory: hand it to localStorage.
      if (writtenBeforeLoad && nativeToken) localStorage.setItem(AUTH_TOKEN_KEY, nativeToken);
      nativeToken = undefined;
    })
    .finally(() => {
      nativeTokenLoaded = true;
    });
  return nativeTokenLoad;
}

/** Resolves once every token write reached secure storage (before a hard navigation). */
export function authTokenPersisted(): Promise<void> {
  return nativeTokenWrite;
}

function persistNativeToken(token: string | null): void {
  nativeToken = token;
  if (!nativeTokenLoaded) writtenBeforeLoad = true;
  // Chained, so writes land in call order and authTokenPersisted covers all.
  nativeTokenWrite = nativeTokenWrite
    .then(() => import("./native/secure-token"))
    .then((m) => (token ? m.writeSecureToken(token) : m.clearSecureToken()))
    .then(() => localStorage.removeItem(TOKEN_CLEARED_KEY))
    .catch((err) => {
      console.error("[AUTH] Secure token write failed:", err);
      if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
      else localStorage.setItem(TOKEN_CLEARED_KEY, "1");
    });
}

export function getStoredAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  if (nativeToken !== undefined) return nativeToken;
  const token = localStorage.getItem(AUTH_TOKEN_KEY);
  if (token) return token;
  const legacyToken = localStorage.getItem(LEGACY_AUTH_TOKEN_KEY);
  if (legacyToken) {
    localStorage.setItem(AUTH_TOKEN_KEY, legacyToken);
    localStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
  }
  return legacyToken;
}

export function setStoredAuthToken(token: string): void {
  if (inSecureTokenMode()) {
    clearLocalAuthToken();
    persistNativeToken(token);
  } else {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    localStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
  }
  // A fresh session means any in-flight expiry handling is stale. Without this
  // reset, a 401 race during login (or a bfcache restore) leaves the flag stuck
  // at true and every future session expiry is silently ignored.
  isHandling401 = false;
}

export function clearStoredAuthToken(): void {
  clearLocalAuthToken();
  if (inSecureTokenMode()) persistNativeToken(null);
}

// 401 on these endpoints means bad credentials, not session expiry — don't redirect.
const AUTH_ENDPOINTS_NO_REDIRECT = ["/api/auth/login", "/api/auth/register"];

export interface ApiFetchOptions {
  /**
   * Whether a 401 may pull the page out from under the caller (default: it may).
   *
   * Pass false when the call is a PROBE rather than something the visitor
   * asked for — the bootstrap `/api/auth/me` that AuthProvider runs on every
   * route, including public ones. A 401 there means the stored token is stale,
   * not that a session the visitor was using has ended, and /playground has no
   * session to expire: it is public by design and is the link in the launch
   * posts. The caller clears the token instead, and AuthGuard decides what a
   * missing session means for the routes that opted into protection (#1727).
   */
  redirectOnSessionExpiry?: boolean;
}

// Module-level flag prevents duplicate redirects when multiple requests fail in parallel.
let isHandling401 = false;

function handleSessionExpired(): void {
  if (isHandling401 || typeof window === "undefined") return;
  isHandling401 = true;
  clearStoredAuthToken();
  const next = `${window.location.pathname}${window.location.search}`;
  const nextParam = next && next !== "/login" ? `&next=${encodeURIComponent(next)}` : "";
  const target = `/login?error=session_expired${nextParam}`;
  // The Capacitor shell: the Keychain clear must land before the reload.
  if (inSecureTokenMode()) {
    void authTokenPersisted().then(() => {
      window.location.href = target;
    });
    return;
  }
  window.location.href = target;
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
  options?: ApiFetchOptions,
): Promise<T> {
  const token = getStoredAuthToken();
  // A multipart body (a Klorn drive upload) needs the browser's own
  // Content-Type, which carries the boundary; a JSON one would break it.
  const isForm = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isForm ? {} : { "Content-Type": "application/json" }),
    // Server-composed reasons render in the language the screen is in, not
    // the stored notification language (api: notify/request-language.ts).
    "Accept-Language": activeUiLocale(),
    ...(init?.headers as Record<string, string>),
  };
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  const request = fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });
  const reads = !init?.method || init.method.toUpperCase() === "GET";
  const res = await (reads ? request : trackWrite(request));

  if (
    res.status === 401 &&
    token &&
    options?.redirectOnSessionExpiry !== false &&
    !AUTH_ENDPOINTS_NO_REDIRECT.some((p) => path.startsWith(p))
  ) {
    handleSessionExpired();
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const refused = new Error(`API ${res.status}: ${body}`);
    noteTasteRefusal(refused);
    throw refused;
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

/** Raw fetch with auth token — for SSE streaming endpoints */
export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getStoredAuthToken();
  const h: Record<string, string> = { "Content-Type": "application/json", ...extra };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

// Open a Google OAuth URL the right way for the platform. The authenticated POST
// that mints this URL already ran in the WebView (carrying the JWT) and baked the
// userId into a signed state, so the URL itself needs no app session — we just
// have to open it where Google ALLOWS OAuth. In a native shell that means the
// SYSTEM browser: Google blocks OAuth inside embedded WebViews (RFC 8252
// "disallowed_useragent"), which is why an in-WebView window.location bounced the
// user back to the app login. On the web, a normal same-tab navigation is correct.
//
// The shell test MUST be isNativeShell(), not isNativePlatform(): the latter only
// sees Capacitor, so inside the Tauri Windows wrapper it answers "no" and this
// falls through to an in-WebView navigation that Google rejects. openExternal()
// then picks the right handoff per shell (Capacitor Browser / Tauri opener).
// Its plain-web branch (window.open) is deliberately NOT used here — the web
// OAuth flow must stay a same-tab navigation so the redirect back lands in the
// app rather than in a popup a blocker may have eaten.
async function openOAuthUrl(url: string): Promise<void> {
  // The consent URL comes from our API, but a provider page is always https:
  // anything else (javascript:, data:, http:, a relative path) is refused
  // rather than navigated to. Callers' catch blocks report it.
  const safeUrl = safeHttpsUrl(url);
  if (safeUrl === null) throw new Error("Refusing to open a non-https OAuth URL");
  if (isNativeShell()) {
    await openExternal(safeUrl);
    return;
  }
  if (typeof window !== "undefined") {
    window.location.href = safeUrl;
  }
}

// Inside the Capacitor shell an account link finishes in the SYSTEM browser,
// which has no Klorn session, so the start asks the callback to deep-link the
// parked handle back to the app (`?appScheme=`, routes/link-handoff.ts); the
// app finishes it with its own session (native/native-bridge.tsx →
// /link/complete). Empty on the web and in the Tauri shell (no deep link there).
function accountLinkRelay(): string {
  return linkRelayQuery({ native: shellKind() === "capacitor", scheme: NATIVE_OAUTH_SCHEME });
}

// Start the Gmail/Calendar OAuth flow without leaking the user's JWT into the
// URL. Calls the header-authed start endpoint, then opens the returned Google
// URL. Throws if there is no session or the API rejects.
export async function startGoogleConnect(): Promise<void> {
  const { url } = await apiFetch<{ url: string }>(`/api/auth/google/start${accountLinkRelay()}`, {
    method: "POST",
  });
  await openOAuthUrl(url);
}

// Start the OAuth flow to link a SECONDARY Google account for calendar
// free/busy only (Pro-gated on the server). Throws (e.g. 403) if the API rejects.
export async function startLinkCalendar(): Promise<void> {
  const { url } = await apiFetch<{ url: string }>(
    `/api/auth/google/link-calendar${accountLinkRelay()}`,
    {
      method: "POST",
    },
  );
  await openOAuthUrl(url);
}

/** Kick off the OAuth flow to link a secondary Google inbox (Pro feature). */
export async function startLinkInbox(): Promise<void> {
  const { url } = await apiFetch<{ url: string }>(
    `/api/auth/google/link-inbox${accountLinkRelay()}`,
    {
      method: "POST",
    },
  );
  await openOAuthUrl(url);
}

/**
 * Start the consent to link a Google account for Google Drive (D5c, picked
 * files only). The server answers 404 while Google Drive is off.
 */
export async function startLinkGoogleDrive(): Promise<void> {
  const { url } = await apiFetch<{ url: string }>(`/api/drive/google/link${accountLinkRelay()}`, {
    method: "POST",
  });
  await openOAuthUrl(url);
}

export async function startLinkOutlookInbox(): Promise<void> {
  const { url } = await apiFetch<{ url: string }>(
    `/api/auth/outlook/link-inbox${accountLinkRelay()}`,
    {
      method: "POST",
    },
  );
  await openOAuthUrl(url);
}
