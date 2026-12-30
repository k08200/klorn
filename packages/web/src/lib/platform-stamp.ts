/**
 * The pure half of lib/platform.ts — no React, so the server-rendered root
 * layout can import the pre-paint script, and the api vitest suite can pin
 * every rule without a browser. lib/platform.ts re-exports all of it.
 *
 * Platform detection (Design System v3, platform-design-system.md §4.1).
 *
 * Three facts about where the web app is running, stamped on <html> before
 * first paint by the inline script in app/layout.tsx (built here by
 * `platformStampScript`), and read back by `usePlatform()`:
 *
 *   data-shell    web | tauri | capacitor — the browser, the Windows desktop
 *                 wrapper (window.__TAURI_INTERNALS__) or the mobile shell
 *                 (window.Capacitor.isNativePlatform()).
 *   data-os       win | mac | other — the keyboard conventions to follow.
 *                 "mac" is every Apple platform (macOS, iPadOS, iOS): the
 *                 shortcut modifier is ⌘ there.
 *   data-density  compact | default | comfortable — which density tokens
 *                 globals.css applies.
 *
 * Density, while the DENSITY_V3 flag is on (default ON since 2026-12-30;
 * NEXT_PUBLIC_DENSITY_V3=0 at build time turns it off): the person's choice in
 * localStorage `klorn.density`, else compact in the Tauri shell and on the web at >= 1200px with a fine pointer,
 * comfortable on a touch (coarse) pointer or in the mobile shell, default
 * otherwise. A coarse pointer never gets compact. With the flag off every
 * device is `default`: the sizes the web has always had (globals.css still
 * gives a coarse pointer its 44px targets).
 *
 * Everything below is a pure function over injected inputs so the api vitest
 * suite can pin it without a browser; runtime callers use the zero-argument
 * wrappers.
 */

export type Shell = "web" | "tauri" | "capacitor";
export type Os = "win" | "mac" | "other";
export type Density = "compact" | "default" | "comfortable";

export const DENSITIES: readonly Density[] = ["compact", "default", "comfortable"];
export const DENSITY_STORAGE_KEY = "klorn.density";
/** Width (CSS px) from which a fine-pointer web window defaults to compact. */
export const COMPACT_MIN_WIDTH = 1200;

/** DENSITY_V3 (default ON): inlined at build time; NEXT_PUBLIC_DENSITY_V3=0 or false is off. */
export function densityV3Enabled(
  env: string | undefined = process.env.NEXT_PUBLIC_DENSITY_V3,
): boolean {
  return env !== "0" && env !== "false";
}

export interface PlatformInfo {
  shell: Shell;
  os: Os;
  density: Density;
  /** True inside a desktop wrapper (today: the Windows Tauri shell). */
  isDesktopShell: boolean;
}

export const SERVER_PLATFORM: PlatformInfo = {
  shell: "web",
  os: "other",
  density: "default",
  isDesktopShell: false,
};

export interface ShellGlobalsLike {
  Capacitor?: { isNativePlatform?: () => boolean };
  __TAURI_INTERNALS__?: unknown;
}

/** Capacitor wins when both are present (lib/native/shell.ts, same rule). */
export function detectShellKind(g: ShellGlobalsLike | undefined): Shell {
  if (!g) return "web";
  if (g.Capacitor?.isNativePlatform?.()) return "capacitor";
  if (g.__TAURI_INTERNALS__) return "tauri";
  return "web";
}

const APPLE_PLATFORM = /Mac|iPhone|iPad|iPod|iOS/i;
const WINDOWS_PLATFORM = /Win/i;

/**
 * The OS family from `navigator.userAgentData.platform` (Chromium; "macOS",
 * "Windows") falling back to `navigator.platform` ("MacIntel", "Win32",
 * "iPhone"). Kept in step with the regexes in platformStampScript.
 */
export function detectOs(uaPlatform: string | undefined, platform: string | undefined): Os {
  const p = uaPlatform || platform || "";
  if (APPLE_PLATFORM.test(p)) return "mac";
  if (WINDOWS_PLATFORM.test(p)) return "win";
  return "other";
}

export function isDensity(value: unknown): value is Density {
  return typeof value === "string" && (DENSITIES as readonly string[]).includes(value);
}

export interface DensityInputs {
  shell: Shell;
  width: number;
  finePointer: boolean;
  coarsePointer: boolean;
  /** The stored choice (localStorage `klorn.density`), raw. */
  stored: string | null;
  enabled: boolean;
}

/** The density with no stored choice (founder decision F2, 2026-12-15). */
export function defaultDensity({
  shell,
  width,
  finePointer,
  coarsePointer,
}: Pick<DensityInputs, "shell" | "width" | "finePointer" | "coarsePointer">): Density {
  if (coarsePointer || shell === "capacitor") return "comfortable";
  if (shell === "tauri") return "compact";
  if (finePointer && width >= COMPACT_MIN_WIDTH) return "compact";
  return "default";
}

export function resolveDensity(inputs: DensityInputs): Density {
  if (!inputs.enabled) return "default";
  const chosen = isDensity(inputs.stored) ? inputs.stored : defaultDensity(inputs);
  // Touch always gets the 44px targets: never compact under a coarse pointer.
  return chosen === "compact" && inputs.coarsePointer ? "comfortable" : chosen;
}

/**
 * The pre-paint IIFE for app/layout.tsx. ES5 and self-contained (it runs
 * before any bundle), with the flag baked in as a literal: the output only
 * ever depends on `enabled`, never on request data. Any failure (storage
 * blocked, no matchMedia) leaves what it could not compute unset, and
 * globals.css falls back to the default density on :root.
 */
export function platformStampScript(enabled: boolean): string {
  return [
    "(function(){try{",
    "var d=document.documentElement,w=window,n=navigator;",
    'var s=w.Capacitor&&w.Capacitor.isNativePlatform&&w.Capacitor.isNativePlatform()?"capacitor":w.__TAURI_INTERNALS__?"tauri":"web";',
    'var p=(n.userAgentData&&n.userAgentData.platform)||n.platform||"";',
    `var o=${APPLE_PLATFORM}.test(p)?"mac":${WINDOWS_PLATFORM}.test(p)?"win":"other";`,
    'd.setAttribute("data-shell",s);d.setAttribute("data-os",o);',
    'var m="default";',
    `if(${enabled ? "true" : "false"}){`,
    "var q=function(x){return !!(w.matchMedia&&w.matchMedia(x).matches)};",
    'var c=q("(pointer: coarse)"),f=q("(pointer: fine)"),t=null;',
    `try{t=w.localStorage.getItem("${DENSITY_STORAGE_KEY}")}catch(e){}`,
    'm=t==="compact"||t==="default"||t==="comfortable"?t:',
    `c||s==="capacitor"?"comfortable":s==="tauri"||(f&&w.innerWidth>=${COMPACT_MIN_WIDTH})?"compact":"default";`,
    'if(m==="compact"&&c)m="comfortable"}',
    'd.setAttribute("data-density",m)',
    "}catch(e){}})()",
  ].join("");
}

/** Anything with getAttribute: <html> in the app, a stub in tests. */
export interface AttributeSource {
  getAttribute(name: string): string | null;
}

/** Read the stamps back off <html>; anything missing reads as the web default. */
export function readPlatformStamp(el: AttributeSource | null | undefined): PlatformInfo {
  if (!el) return SERVER_PLATFORM;
  const rawShell = el.getAttribute("data-shell");
  const rawOs = el.getAttribute("data-os");
  const rawDensity = el.getAttribute("data-density");
  const shell: Shell = rawShell === "tauri" || rawShell === "capacitor" ? rawShell : "web";
  const os: Os = rawOs === "win" || rawOs === "mac" ? rawOs : "other";
  const density: Density = isDensity(rawDensity) ? rawDensity : "default";
  return { shell, os, density, isDesktopShell: shell === "tauri" };
}

export const PLATFORM_STAMP_ATTRIBUTES = ["data-shell", "data-os", "data-density"] as const;
