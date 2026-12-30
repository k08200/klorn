/**
 * Platform for render (Design System v3, platform-design-system.md §4.1):
 * `usePlatform()` reads the data-shell / data-os / data-density stamps that
 * the pre-paint script in app/layout.tsx puts on <html>, `setDensity()`
 * changes the density, and the ⌘/Ctrl helpers serve the key hints. The pure
 * rules (detection, the density default, the script itself) live in
 * ./platform-stamp, re-exported here.
 */

import { useSyncExternalStore } from "react";
import {
  DENSITY_STORAGE_KEY,
  type Density,
  densityV3Enabled,
  detectOs,
  PLATFORM_STAMP_ATTRIBUTES,
  type PlatformInfo,
  readPlatformStamp,
  resolveDensity,
  SERVER_PLATFORM,
} from "./platform-stamp";

export * from "./platform-stamp";

function subscribeToStamp(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [...PLATFORM_STAMP_ATTRIBUTES],
  });
  return () => observer.disconnect();
}

let cachedKey = "";
let cachedInfo: PlatformInfo = SERVER_PLATFORM;

/** A stable object per stamp value, as useSyncExternalStore requires. */
function platformSnapshot(): PlatformInfo {
  if (typeof document === "undefined") return SERVER_PLATFORM;
  const info = readPlatformStamp(document.documentElement);
  const key = `${info.shell}|${info.os}|${info.density}`;
  if (key !== cachedKey) {
    cachedKey = key;
    cachedInfo = info;
  }
  return cachedInfo;
}

/**
 * The stamped platform, for render: `{ shell, os, density, isDesktopShell }`.
 * The server snapshot is the web default and React swaps in the client value
 * right after hydration, so markup never mismatches; a density change
 * (setDensity) re-renders every reader.
 */
export function usePlatform(): PlatformInfo {
  return useSyncExternalStore(subscribeToStamp, platformSnapshot, () => SERVER_PLATFORM);
}

const COARSE_POINTER_QUERY = "(pointer: coarse)";

function subscribeToCoarsePointer(onChange: () => void): () => void {
  const query = window.matchMedia?.(COARSE_POINTER_QUERY);
  query?.addEventListener?.("change", onChange);
  return () => query?.removeEventListener?.("change", onChange);
}

/**
 * True while touch is the main pointer. Every density then renders as
 * comfortable (resolveDensity), so there is nothing to choose.
 */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribeToCoarsePointer,
    () => window.matchMedia?.(COARSE_POINTER_QUERY).matches ?? false,
    () => false,
  );
}

/**
 * Store (or, with `null`, forget) the person's density and re-stamp <html>.
 * For the Settings ▸ Appearance ▸ Density row (Wave 2, behind DENSITY_V3).
 */
export function setDensity(choice: Density | null): void {
  if (typeof window === "undefined") return;
  try {
    if (choice) window.localStorage.setItem(DENSITY_STORAGE_KEY, choice);
    else window.localStorage.removeItem(DENSITY_STORAGE_KEY);
  } catch {
    // Storage blocked: the stamp below still applies to this page view.
  }
  const matches = (query: string) => window.matchMedia?.(query).matches ?? false;
  const density = resolveDensity({
    shell: readPlatformStamp(document.documentElement).shell,
    width: window.innerWidth,
    finePointer: matches("(pointer: fine)"),
    coarsePointer: matches(COARSE_POINTER_QUERY),
    stored: choice,
    enabled: densityV3Enabled(),
  });
  document.documentElement.setAttribute("data-density", density);
}

/**
 * True on macOS / iOS, where the shortcut modifier is ⌘; everywhere else
 * (Windows — including the WebView2 desktop shell — Linux, Android) it is Ctrl.
 * userAgentData is the non-deprecated source where it exists (Chromium);
 * navigator.platform covers Safari and Firefox.
 */
export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const uaPlatform = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData?.platform;
  return detectOs(uaPlatform, navigator.platform) === "mac";
}

const noopSubscribe = () => () => {};

/**
 * isApplePlatform() for render. The server snapshot is `true` (⌘, the prior
 * hard-coded hint), and React swaps in the client value right after
 * hydration, so markup never mismatches.
 */
export function useIsApplePlatform(): boolean {
  return useSyncExternalStore(noopSubscribe, isApplePlatform, () => true);
}

/** Display label of the shortcut modifier: "⌘" on Apple platforms, "Ctrl" elsewhere. */
export function modKeyLabel(isApple: boolean): string {
  return isApple ? "⌘" : "Ctrl";
}
