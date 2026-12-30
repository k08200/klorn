"use client";

import { useEffect, useState } from "react";

/**
 * Theme selection: "system" follows the OS; explicit choices persist.
 * The <html> class is stamped pre-hydration by the inline script in layout.tsx,
 * so the first paint is already correct, and that script also follows an OS
 * change on every page while the choice is "system". This module only handles
 * the choice itself.
 */
export type ThemeChoice = "system" | "light" | "dark";

export const THEME_STORAGE_KEY = "klorn-theme";

export function readThemeChoice(): ThemeChoice {
  if (typeof window === "undefined") return "system";
  const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
  return raw === "light" || raw === "dark" ? raw : "system";
}

function systemPrefersDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyThemeChoice(choice: ThemeChoice): void {
  const dark = choice === "dark" || (choice === "system" && systemPrefersDark());
  document.documentElement.classList.toggle("dark", dark);
}

export function setThemeChoice(choice: ThemeChoice): void {
  if (choice === "system") {
    window.localStorage.removeItem(THEME_STORAGE_KEY);
  } else {
    window.localStorage.setItem(THEME_STORAGE_KEY, choice);
  }
  applyThemeChoice(choice);
}

/** Settings-UI hook: current choice + setter. */
export function useThemeChoice(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const [choice, setChoice] = useState<ThemeChoice>("system");

  useEffect(() => {
    setChoice(readThemeChoice());
  }, []);

  const update = (next: ThemeChoice) => {
    setChoice(next);
    setThemeChoice(next);
  };
  return [choice, update];
}
