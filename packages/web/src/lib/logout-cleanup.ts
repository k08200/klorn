import { resetComposeDrafts } from "../components/mail/compose-draft-store";
import { resetForwardDrafts } from "../components/mail/forward-draft-store";
import { API_BASE, getStoredAuthToken } from "./api";
import { resetChatSession } from "./chat-turn-store";
import { getPushDeviceId } from "./push";

/**
 * localStorage keys that hold SECRETS (beyond the session token, which
 * clearStoredAuthToken owns). Must match the playground's keyStorageFor()
 * scheme in app/playground/key-storage.ts — the visitor's own LLM provider keys
 * live only in this browser, so logout on a shared machine must wipe them.
 * (CASA 6.6.1: browser storage securely cleared during logout, 2026-08-13.)
 */
const SENSITIVE_STORAGE_KEYS = [
  "klorn-playground-key",
  // The OpenRouter tab is retired (2026-11-01); its slots stay listed so a key
  // saved by an older build is still wiped at sign-out.
  "klorn-playground-key-openrouter",
  "klorn-playground-key-gemini",
  "klorn-playground-key-openai",
  "klorn-playground-key-anthropic",
  // Consent markers for "Remember this key on this device" — not secrets, but
  // they belong to the signed-out user's choice.
  "klorn-playground-remember-openrouter",
  "klorn-playground-remember-gemini",
  "klorn-playground-remember-openai",
  "klorn-playground-remember-anthropic",
] as const;

/**
 * sessionStorage keys under this prefix hold Mail v2 view state: the lane,
 * account, filter and search the list was on, and the mail last read. Not
 * secrets, but they describe the previous user's mail, so logout drops them.
 */
const MAIL_VIEW_STATE_PREFIX = "klorn.mailV2.";
// Per-tab view and onboarding-return state. Nothing here is a secret, but it
// belongs to the signed-out user: a pending onboarding connect marker left in
// the tab would otherwise route the next account's OAuth return to /onboarding.
export const SESSION_STATE_PREFIXES: readonly string[] = [
  MAIL_VIEW_STATE_PREFIX,
  "klorn.onboardingV2.",
  // A pending organization invite token (app/team-invite): the next account
  // in this tab must not inherit it.
  "klorn.teamInviteToken",
];

/** The keys under `prefix`, collected first so removing them cannot skip one. */
export function keysWithPrefix(storage: Pick<Storage, "length" | "key">, prefix: string): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

export function clearSensitiveStorage(): void {
  if (typeof window === "undefined") return;
  // The assistant chat's draft and chosen conversation live in memory for the
  // life of the tab (lib/chat-turn-store.ts): the next account starts fresh.
  resetChatSession();
  // So do unsent new mails and forwards (compose-draft-store.ts, forward-draft-store.ts).
  resetComposeDrafts();
  resetForwardDrafts();
  for (const key of SENSITIVE_STORAGE_KEYS) {
    localStorage.removeItem(key);
  }
  try {
    for (const prefix of SESSION_STATE_PREFIXES) {
      for (const key of keysWithPrefix(sessionStorage, prefix)) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // sessionStorage unavailable (private mode): there is nothing to clear.
  }
}

/**
 * Tell the API to drop this token's device session so the JWT is rejected
 * server-side from now on — clearing localStorage alone leaves the token
 * valid until natural expiry (CASA 2.2.1). Fire-and-forget by design:
 * logout must complete instantly even when the API is unreachable, and the
 * 7-day TTL plus the device-session check bound the damage of a lost call.
 */
export function revokeServerSession(token: string | null = getStoredAuthToken()): void {
  if (!token) return;
  void fetch(`${API_BASE}/api/auth/logout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    // This browser stops getting alerts with the session (auth/end-sessions.ts).
    body: JSON.stringify({ pushDeviceId: getPushDeviceId() }),
    keepalive: true,
  }).catch(() => {
    // Best effort — see above.
  });
}
