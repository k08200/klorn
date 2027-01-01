"use client";

/**
 * Language choice for a signed-out visitor (sign-in, sign-up, playground), who has no Settings to open. The
 * pick is kept where Settings keeps it (ui-locale.ts), so sign-in and the app
 * follow it. Signed in, Settings is the one place to choose, so this is absent.
 */

import { useAuth } from "@/lib/auth";
import { useT } from "@/lib/i18n";
import { savePickedLocale, UI_LOCALES, type UiLocale } from "@/lib/ui-locale";

/** Languages name themselves, whatever language the page is in. */
const LANGUAGE_NAME: Record<UiLocale, string> = { en: "English", ko: "한국어", zh: "简体中文" };

export function LanguagePicker() {
  const { user, loading } = useAuth();
  const { t, locale, setLocale } = useT();
  if (loading || user) return null;

  const pick = (language: UiLocale) => {
    // Also without storage: the page still changes, for this visit.
    setLocale(language);
    if (savePickedLocale(language)) window.dispatchEvent(new Event("klorn-profile-updated"));
  };

  return (
    <select
      aria-label={t("settings.language")}
      value={locale}
      onChange={(e) => pick(e.target.value as UiLocale)}
      className="focus-ring min-h-9 rounded-control border border-hairline-control bg-surface-panel px-2 text-role-label text-ink-2 transition-colors duration-120 ease-fluid hover:text-ink pointer-coarse:min-h-11 max-md:min-h-11"
    >
      {UI_LOCALES.map((language) => (
        <option key={language} value={language}>
          {LANGUAGE_NAME[language]}
        </option>
      ))}
    </select>
  );
}
