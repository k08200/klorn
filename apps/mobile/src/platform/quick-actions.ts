/**
 * Long-press the app icon (stage 3): New mail, Approvals, Search — and the
 * Siri / Shortcuts phrases (iOS KlornIntents.swift): urgent mail, approvals —
 * and the home screen widget's cells (urgent, calendar, approvals). The native
 * shells (iOS AppDelegate.swift KlornQuickActions, Android
 * res/xml/shortcuts.xml) open `ai.klorn.app://quick/<action>`; a running app
 * hears it as appUrlOpen, a cold launch reads it once from App.getLaunchUrl.
 *
 * In a browser there is no app icon; a `klorn:quick-action` DOM event (detail:
 * the action) stands in, so e2e drives the same path.
 */
import { App } from "@capacitor/app";
import { NATIVE_OAUTH_SCHEME } from "../config";
import { isNative } from "./native";

export const QUICK_ACTIONS = ["compose", "approvals", "search", "urgent", "calendar"] as const;
export type QuickAction = (typeof QUICK_ACTIONS)[number];

export const QUICK_ACTION_EVENT = "klorn:quick-action";

function isQuickAction(value: unknown): value is QuickAction {
  return typeof value === "string" && (QUICK_ACTIONS as readonly string[]).includes(value);
}

/** The action in `ai.klorn.app://quick/<action>`, or null for any other URL. */
export function parseQuickAction(url: string, scheme = NATIVE_OAUTH_SCHEME): QuickAction | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${scheme}:`) return null;
  // Custom-scheme URLs parse as host + path in some engines, path-only in others.
  const parts = `${parsed.host}/${parsed.pathname}`.split("/").filter(Boolean);
  if (parts.length !== 2 || parts[0] !== "quick") return null;
  return isQuickAction(parts[1]) ? parts[1] : null;
}

// A cold launch's URL is read once per process: signing out and back in
// remounts the listener, and must not replay the action that opened the app.
let launchRead = false;

/** Listen for long-press actions; returns the unsubscribe. */
export function installQuickActions(onAction: (action: QuickAction) => void): () => void {
  let alive = true;
  if (!isNative()) {
    const onEvent = (e: Event) => {
      const action = (e as CustomEvent<unknown>).detail;
      if (isQuickAction(action)) onAction(action);
    };
    window.addEventListener(QUICK_ACTION_EVENT, onEvent);
    return () => window.removeEventListener(QUICK_ACTION_EVENT, onEvent);
  }
  let remove: (() => void) | null = null;
  void App.addListener("appUrlOpen", (event) => {
    const action = parseQuickAction(event.url);
    if (action) onAction(action);
  }).then((handle) => {
    if (!alive) void handle.remove();
    else remove = () => void handle.remove();
  });
  if (!launchRead) {
    launchRead = true;
    void App.getLaunchUrl()
      .then((launch) => {
        const action = launch ? parseQuickAction(launch.url) : null;
        if (alive && action) onAction(action);
      })
      .catch(() => {});
  }
  return () => {
    alive = false;
    remove?.();
  };
}
