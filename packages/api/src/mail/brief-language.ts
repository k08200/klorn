/**
 * Which language a cached thread brief or sender dossier is in (#2116). Both
 * are written in the reader's app language, so after a switch the cached text
 * is stale even when no new mail arrived.
 *
 * Rows from before the `language` column are read by script: Hangul is Korean,
 * Han without Hangul is Chinese, anything else English. A wrong guess (an
 * English text quoting a Korean name) costs one regeneration, which stamps the
 * row.
 */

import { isShippedLanguage, type ShippedLanguage } from "../shipped-languages.js";

export function cachedTextLanguage(stored: string | null | undefined, text: string): string {
  if (isShippedLanguage(stored)) return stored;
  if (/\p{Script=Hangul}/u.test(text)) return "ko";
  if (/\p{Script=Han}/u.test(text)) return "zh";
  return "en";
}

/** The cached text can be served to a reader of `lang` (no text suits everyone). */
export function isInLanguage(
  row: { language?: string | null },
  text: string,
  lang: ShippedLanguage,
): boolean {
  return text.trim() === "" || cachedTextLanguage(row.language, text) === lang;
}
