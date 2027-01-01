/** The words of every language, for code outside React as well (i18n.tsx is the hook). */
import en from "./locales/en";
import ko from "./locales/ko";
import zh from "./locales/zh";
import { stateWord } from "./state-words";
import type { UiLocale } from "./ui-locale";

// English is the source of truth for keys; every other locale is a full
// mirror, enforced in CI by .github/scripts/check-i18n-parity.mjs. Tables
// live one-per-file under ./locales.
export const translations: Record<UiLocale, Record<string, string>> = { en, ko, zh };

/** Words in a given language, for a mail that is not in the app's language. */
export function translateIn(locale: UiLocale, key: string, vars?: Record<string, string>): string {
  let str = stateWord(locale, key) || translations[locale]?.[key] || translations.en[key] || key;
  for (const [k, v] of Object.entries(vars ?? {})) {
    // A function replacement: a value such as a file name may hold "$&".
    str = str.replace(`{${k}}`, () => v);
  }
  return str;
}
