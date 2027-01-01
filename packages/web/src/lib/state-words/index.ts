/**
 * The words for users who see mail by its four states (FOUR_STATES_ENABLED): the same keys
 * as ../locales, held apart while both ways of showing mail are in the app. A key that is
 * not here reads the same either way. When the five lanes leave the screens for good, these
 * replace the words there and this folder goes.
 */

import type { UiLocale } from "../ui-locale";
import en from "./en";
import ko from "./ko";
import zh from "./zh";

export const stateWords: Record<UiLocale, Record<string, string>> = { en, ko, zh };

/** What the signed-in user is shown; null while nobody is. */
let forUser: boolean | null = null;
/** What the server shows everyone, for the pages before sign-in. */
let forAll = false;
const listeners = new Set<() => void>();

export const stateWordsOn = (): boolean => forUser ?? forAll;

function change(apply: () => void): void {
  const before = stateWordsOn();
  apply();
  if (stateWordsOn() !== before) for (const listener of listeners) listener();
}

export function setUserStateWords(next: boolean | null): void {
  change(() => {
    forUser = next;
  });
}

export function setPublicStateWords(next: boolean): void {
  change(() => {
    forAll = next;
  });
}

export function subscribeStateWords(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The word of the four states for this key, or nothing when it is off or the same. */
export function stateWord(locale: UiLocale, key: string): string | undefined {
  return stateWordsOn() ? (stateWords[locale]?.[key] ?? stateWords.en[key]) : undefined;
}
