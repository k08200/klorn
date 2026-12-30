/**
 * The UI language the reader picked (Settings → Language), readable outside
 * React. i18n.tsx renders with it; apiFetch sends it as Accept-Language so
 * server-composed reasons arrive in the language the screen is in, not the
 * stored notification language (packages/api/src/notify/request-language.ts).
 *
 * English is the default and every other locale is opt-in — a Korean or
 * Chinese browser still lands in English unless the user picks 한국어 or
 * 中文（简体）. We intentionally do NOT follow navigator.language, so a browser
 * in a language Klorn does not ship (ja, es, fr, de, …) is English too.
 *
 * One exception, for a visitor who has picked nothing: the public playground
 * reads `?lang=` from its own address, which the Korean and Chinese website
 * pages put there. It is never stored and holds on that page only.
 *
 * Shipped: en, ko and zh (Simplified Chinese). ja/es/fr/de were retired on
 * 2026-11-17; a profile still holding one of them fails isUiLocale and reads
 * as English.
 */

/** Mirrors the server's SHIPPED_LANGUAGES (packages/api/src/shipped-languages.ts). */
export const UI_LOCALES = ["en", "ko", "zh"] as const;
export type UiLocale = (typeof UI_LOCALES)[number];

export const PROFILE_KEY = "klorn-profile";
const LEGACY_KEY_PREFIX = "ev" + "e";
export const LEGACY_PROFILE_KEY = `${LEGACY_KEY_PREFIX}-profile`;

function storedProfile(): string | null {
  const stored = localStorage.getItem(PROFILE_KEY);
  if (stored) return stored;
  const legacyStored = localStorage.getItem(LEGACY_PROFILE_KEY);
  if (legacyStored) {
    localStorage.setItem(PROFILE_KEY, legacyStored);
    localStorage.removeItem(LEGACY_PROFILE_KEY);
  }
  return legacyStored;
}

export function isUiLocale(value: unknown): value is UiLocale {
  return typeof value === "string" && (UI_LOCALES as readonly string[]).includes(value);
}

/** The playground reads its language from `?lang=`; no other page does. */
const LINK_LANGUAGE_PATH = /^\/playground\/?$/;
const LINK_LANGUAGE_PARAM = "lang";

function linkedLocale(): UiLocale | null {
  const { pathname, search } = window.location;
  if (!LINK_LANGUAGE_PATH.test(pathname)) return null;
  const language = new URLSearchParams(search).get(LINK_LANGUAGE_PARAM);
  return isUiLocale(language) ? language : null;
}

/** The language someone picked on this device; null when none, or malformed. */
function pickedLocale(): UiLocale | null {
  try {
    const stored = storedProfile();
    if (stored) {
      const { language } = JSON.parse(stored) as { language?: unknown };
      if (isUiLocale(language)) return language;
    }
  } catch {
    // A malformed profile or blocked storage reads as no pick.
  }
  return null;
}

/**
 * The active UI locale: the pick, else the playground link's language, else
 * "en" (also on the server).
 */
export function activeUiLocale(): UiLocale {
  if (typeof window === "undefined") return "en";
  return pickedLocale() ?? linkedLocale() ?? "en";
}

/**
 * Keep a language picked outside Settings, in the same place Settings keeps it
 * and leaving the rest of the stored profile alone. False when the browser
 * blocks storage.
 */
export function savePickedLocale(language: UiLocale): boolean {
  try {
    let base: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(storedProfile() ?? "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>;
      }
    } catch {
      // Malformed: start from an empty profile.
    }
    localStorage.setItem(PROFILE_KEY, JSON.stringify({ ...base, language }));
    return true;
  } catch {
    return false;
  }
}
