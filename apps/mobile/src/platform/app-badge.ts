/**
 * The number on the app icon (stage 3): what the tab badges show, added up
 * (layout/nav-items.ts tabCounts; app/AppBadge.tsx). Native only
 * (@capawesome/capacitor-badge, loaded on first use) and only where the
 * person allowed notifications, which on iOS carries badge permission. Never
 * throws: a badge is a hint, not control flow.
 *
 * A browser has no icon; the last value set is kept on
 * `window.__klornAppBadge` so e2e can read what the app would show.
 */
import { hasPlugin, isNative } from "./native";

type BadgeModule = typeof import("@capawesome/capacitor-badge");
let loaded: Promise<BadgeModule | null> | null = null;

function plugin(): Promise<BadgeModule | null> {
  if (!isNative() || !hasPlugin("Badge")) return Promise.resolve(null);
  loaded ??= import("@capawesome/capacitor-badge").catch(() => null);
  return loaded;
}

function record(count: number) {
  if (!isNative() && typeof window !== "undefined") {
    (window as unknown as { __klornAppBadge?: number }).__klornAppBadge = count;
  }
}

export async function setAppBadge(count: number): Promise<void> {
  record(count);
  const m = await plugin();
  if (!m) return;
  try {
    const { isSupported } = await m.Badge.isSupported();
    if (!isSupported) return;
    const { display } = await m.Badge.checkPermissions();
    if (display !== "granted") return;
    if (count > 0) await m.Badge.set({ count });
    else await m.Badge.clear();
  } catch {
    // A launcher without badges, or permission withdrawn mid-call.
  }
}

export function clearAppBadge(): Promise<void> {
  return setAppBadge(0);
}
