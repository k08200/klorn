"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import en from "./locales/en";
import ko from "./locales/ko";
import zh from "./locales/zh";
import { activeUiLocale, LEGACY_PROFILE_KEY, PROFILE_KEY, type UiLocale } from "./ui-locale";

/**
 * Shipped UI locales: en, ko, zh (Simplified). Mirrors the server's
 * SHIPPED_LANGUAGES so the app a user reads and the notifications they receive
 * can speak the same language (packages/api/src/shipped-languages.ts).
 */
export type Locale = UiLocale;

// English is the source of truth for keys; every other locale is a full
// mirror, enforced in CI by .github/scripts/check-i18n-parity.mjs. Tables
// live one-per-file under ./locales.
const translations: Record<Locale, Record<string, string>> = { en, ko, zh };

/**
 * Dev-time echo of the CI parity guard. The guard
 * (.github/scripts/check-i18n-parity.mjs) is what actually blocks a merge;
 * this only shortens the feedback loop while editing locally.
 */
function verifyTranslationSymmetry(): void {
  const locales = Object.keys(translations) as Locale[];
  if (locales.length === 0) return;
  const base = locales[0];
  const baseKeys = new Set(Object.keys(translations[base]));

  for (const locale of locales.slice(1)) {
    const localeKeys = new Set(Object.keys(translations[locale]));
    const missing = [...baseKeys].filter((k) => !localeKeys.has(k));
    const extra = [...localeKeys].filter((k) => !baseKeys.has(k));
    if (missing.length > 0) {
      // biome-ignore lint/suspicious/noConsole: dev-time i18n validation
      console.warn(`[i18n] "${locale}" missing keys: ${missing.join(", ")}`);
    }
    if (extra.length > 0) {
      // biome-ignore lint/suspicious/noConsole: dev-time i18n validation
      console.warn(`[i18n] "${locale}" has unexpected keys: ${extra.join(", ")}`);
    }
  }
}

if (process.env.NODE_ENV !== "production") {
  verifyTranslationSymmetry();
}

/** The BCP-47 tag for <html lang> per UI locale. */
const HTML_LANG: Record<Locale, string> = { en: "en", ko: "ko", zh: "zh-Hans" };

interface I18nContextType {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: string, vars?: Record<string, string>) => string;
}

/** Words in a given language, for a mail that is not in the app's language. */
export function translateIn(locale: Locale, key: string, vars?: Record<string, string>): string {
  let str = translations[locale]?.[key] || translations.en[key] || key;
  for (const [k, v] of Object.entries(vars ?? {})) {
    // A function replacement: a value such as a file name may hold "$&".
    str = str.replace(`{${k}}`, () => v);
  }
  return str;
}

const I18nContext = createContext<I18nContextType | null>(null);

function detectLocale(): Locale {
  // The check is against the locale LIST (ui-locale.ts), not a hardcoded
  // code: this used to read `language === "ko"`, which silently ignored every
  // language added after Korean.
  return activeUiLocale();
}

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>("en");
  const pathname = usePathname();

  // Per page, not once: a language from the playground's link (ui-locale.ts)
  // ends when the visitor leaves the playground.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname is the trigger; detectLocale reads the address itself
  useEffect(() => {
    setLocaleState(detectLocale());
  }, [pathname]);

  useEffect(() => {
    // Re-detect when profile settings change in another tab/window…
    const onStorage = (e: StorageEvent) => {
      if (e.key === PROFILE_KEY || e.key === LEGACY_PROFILE_KEY) {
        setLocaleState(detectLocale());
      }
    };
    // …and in THIS tab (the storage event never fires in the writing tab, so
    // Settings dispatches this after saving the profile).
    const onProfileUpdated = () => setLocaleState(detectLocale());
    window.addEventListener("storage", onStorage);
    window.addEventListener("klorn-profile-updated", onProfileUpdated);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("klorn-profile-updated", onProfileUpdated);
    };
  }, []);

  // <html lang> follows the UI language (WCAG 3.1.1), so screen readers pick
  // the right voice and :lang(ko) typography applies (globals.css). zh is
  // Simplified Chinese, so it is tagged zh-Hans (still matches :lang(zh)).
  useEffect(() => {
    document.documentElement.lang = HTML_LANG[locale];
  }, [locale]);

  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
  }, []);

  const t = useCallback(
    (key: string, vars?: Record<string, string>): string => translateIn(locale, key, vars),
    [locale],
  );

  return <I18nContext.Provider value={{ locale, setLocale, t }}>{children}</I18nContext.Provider>;
}

export function useT() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useT must be used within I18nProvider");
  return ctx;
}
