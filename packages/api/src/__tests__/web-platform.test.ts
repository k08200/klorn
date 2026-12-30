// Pins packages/web/src/lib/platform.ts and platform-stamp.ts — the
// data-shell / data-os / data-density stamps of Design System v3
// (docs/design/redesign-2026-12/platform-design-system.md §4.1) and the
// founder's density defaults (README §2, F2). Run from the api suite because
// the web package has no unit-test runner. The pre-paint script itself is
// executed in a vm sandbox with stubbed browser globals, so the string that
// ships in <head> is what is tested, not a re-implementation of it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import * as platform from "../../../web/src/lib/platform";
import {
  COMPACT_MIN_WIDTH,
  DENSITY_STORAGE_KEY,
  type Density,
  defaultDensity,
  densityV3Enabled,
  detectOs,
  detectShellKind,
  isDensity,
  platformStampScript,
  readPlatformStamp,
  resolveDensity,
  SERVER_PLATFORM,
} from "../../../web/src/lib/platform-stamp";

const WEB = resolve(__dirname, "../../../web/src");
// Normalised to LF: a Windows checkout (core.autocrlf) writes CRLF, and the
// source assertions below are about content, not line endings.
const readLf = (path: string) => readFileSync(resolve(WEB, path), "utf8").replace(/\r\n/g, "\n");
const LAYOUT = readLf("app/layout.tsx");
const CSS = readLf("app/globals.css");

interface StampEnv {
  tauri?: boolean;
  capacitor?: boolean;
  uaPlatform?: string;
  platform?: string;
  width?: number;
  coarse?: boolean;
  fine?: boolean;
  stored?: string | null;
  storageThrows?: boolean;
  noMatchMedia?: boolean;
}

/** Run the pre-paint script against fake globals; returns the stamped attributes. */
function runStamp(enabled: boolean, env: StampEnv = {}): Record<string, string> {
  const attrs: Record<string, string> = {};
  const window: Record<string, unknown> = {
    innerWidth: env.width ?? 1440,
    localStorage: {
      getItem: (key: string) => {
        if (env.storageThrows) throw new Error("SecurityError");
        return key === DENSITY_STORAGE_KEY ? (env.stored ?? null) : null;
      },
    },
  };
  if (!env.noMatchMedia) {
    window.matchMedia = (query: string) => ({
      matches:
        (query === "(pointer: coarse)" && env.coarse === true) ||
        (query === "(pointer: fine)" && (env.fine ?? !env.coarse)),
    });
  }
  if (env.tauri) window.__TAURI_INTERNALS__ = {};
  if (env.capacitor) window.Capacitor = { isNativePlatform: () => true };
  const sandbox = {
    window,
    navigator: {
      platform: env.platform ?? "Win32",
      userAgentData: env.uaPlatform ? { platform: env.uaPlatform } : undefined,
    },
    document: {
      documentElement: {
        setAttribute: (name: string, value: string) => {
          attrs[name] = value;
        },
      },
    },
  };
  runInNewContext(platformStampScript(enabled), sandbox);
  return attrs;
}

describe("shell and OS detection", () => {
  it("detects the shell; Capacitor wins over a stray Tauri global", () => {
    expect(detectShellKind(undefined)).toBe("web");
    expect(detectShellKind({})).toBe("web");
    expect(detectShellKind({ __TAURI_INTERNALS__: {} })).toBe("tauri");
    expect(detectShellKind({ Capacitor: { isNativePlatform: () => true } })).toBe("capacitor");
    expect(detectShellKind({ Capacitor: { isNativePlatform: () => false } })).toBe("web");
    expect(
      detectShellKind({ Capacitor: { isNativePlatform: () => true }, __TAURI_INTERNALS__: {} }),
    ).toBe("capacitor");
  });

  it("maps userAgentData first, navigator.platform second, to win | mac | other", () => {
    expect(detectOs("Windows", "MacIntel")).toBe("win");
    expect(detectOs("macOS", undefined)).toBe("mac");
    expect(detectOs(undefined, "MacIntel")).toBe("mac");
    expect(detectOs(undefined, "Win32")).toBe("win");
    expect(detectOs(undefined, "iPhone")).toBe("mac");
    expect(detectOs(undefined, "iPad")).toBe("mac");
    expect(detectOs("Linux", "Linux x86_64")).toBe("other");
    expect(detectOs("Android", undefined)).toBe("other");
    expect(detectOs(undefined, undefined)).toBe("other");
  });
});

describe("density (founder decision F2)", () => {
  const base = { shell: "web" as const, width: 1440, finePointer: true, coarsePointer: false };

  it("defaults: compact in Tauri and on a wide fine-pointer web; comfortable on touch; else default", () => {
    expect(defaultDensity({ ...base, shell: "tauri", width: 800 })).toBe("compact");
    expect(defaultDensity(base)).toBe("compact");
    expect(defaultDensity({ ...base, width: COMPACT_MIN_WIDTH })).toBe("compact");
    expect(defaultDensity({ ...base, width: COMPACT_MIN_WIDTH - 1 })).toBe("default");
    expect(defaultDensity({ ...base, finePointer: false })).toBe("default");
    expect(defaultDensity({ ...base, finePointer: false, coarsePointer: true })).toBe(
      "comfortable",
    );
    expect(defaultDensity({ ...base, shell: "capacitor" })).toBe("comfortable");
    expect(COMPACT_MIN_WIDTH).toBe(1200);
  });

  it("a stored choice wins, but touch never gets compact", () => {
    const on = { ...base, enabled: true };
    expect(resolveDensity({ ...on, stored: "comfortable" })).toBe("comfortable");
    expect(resolveDensity({ ...on, width: 800, stored: "compact" })).toBe("compact");
    expect(resolveDensity({ ...on, stored: "bogus" })).toBe("compact");
    expect(resolveDensity({ ...on, stored: null, width: 800 })).toBe("default");
    expect(
      resolveDensity({ ...on, coarsePointer: true, finePointer: false, stored: "compact" }),
    ).toBe("comfortable");
  });

  it("with DENSITY_V3 off every device is default", () => {
    for (const stored of [null, "compact", "comfortable"]) {
      expect(resolveDensity({ ...base, shell: "tauri", stored, enabled: false })).toBe("default");
    }
  });

  it("the flag is on unless NEXT_PUBLIC_DENSITY_V3 turns it off", () => {
    expect(densityV3Enabled(undefined)).toBe(true);
    expect(densityV3Enabled("")).toBe(true);
    expect(densityV3Enabled("0")).toBe(false);
    expect(densityV3Enabled("false")).toBe(false);
    expect(densityV3Enabled("1")).toBe(true);
    expect(densityV3Enabled("true")).toBe(true);
  });

  it("isDensity accepts exactly the three modes", () => {
    for (const d of ["compact", "default", "comfortable"] satisfies Density[]) {
      expect(isDensity(d)).toBe(true);
    }
    for (const d of ["", "cozy", null, 1, undefined]) expect(isDensity(d)).toBe(false);
  });
});

describe("the pre-paint stamp script", () => {
  it("stamps shell, OS and the default density with the flag off", () => {
    expect(runStamp(false, { tauri: true, platform: "Win32" })).toEqual({
      "data-shell": "tauri",
      "data-os": "win",
      "data-density": "default",
    });
    expect(runStamp(false, { stored: "compact" })["data-density"]).toBe("default");
  });

  it("follows the same rules as resolveDensity with the flag on", () => {
    expect(runStamp(true, { tauri: true, width: 900 })["data-density"]).toBe("compact");
    expect(runStamp(true, { width: 1440 })["data-density"]).toBe("compact");
    expect(runStamp(true, { width: 1199 })["data-density"]).toBe("default");
    expect(runStamp(true, { width: 1440, fine: false })["data-density"]).toBe("default");
    expect(runStamp(true, { coarse: true, width: 1440 })["data-density"]).toBe("comfortable");
    expect(runStamp(true, { capacitor: true, platform: "iPhone" })).toEqual({
      "data-shell": "capacitor",
      "data-os": "mac",
      "data-density": "comfortable",
    });
    expect(runStamp(true, { stored: "comfortable" })["data-density"]).toBe("comfortable");
    expect(runStamp(true, { stored: "compact", coarse: true })["data-density"]).toBe("comfortable");
  });

  it("agrees with detectOs on userAgentData and navigator.platform", () => {
    expect(runStamp(true, { uaPlatform: "macOS", platform: "Win32" })["data-os"]).toBe("mac");
    expect(runStamp(true, { platform: "MacIntel" })["data-os"]).toBe("mac");
    expect(runStamp(true, { platform: "Linux x86_64" })["data-os"]).toBe("other");
  });

  it("survives blocked storage and a missing matchMedia", () => {
    expect(runStamp(true, { storageThrows: true, width: 1440 })["data-density"]).toBe("compact");
    expect(runStamp(true, { noMatchMedia: true, width: 1440 })["data-density"]).toBe("default");
  });

  it("is a constant: only the flag changes it", () => {
    expect(platformStampScript(true)).toBe(platformStampScript(true));
    expect(platformStampScript(true)).not.toBe(platformStampScript(false));
    expect(platformStampScript(false)).toContain("if(false)");
  });
});

describe("app/layout.tsx wires the stamp", () => {
  it("renders the stamp script in <head> from platform-stamp (no React import on the server)", () => {
    expect(LAYOUT).toMatch(/from "\.\.\/lib\/platform-stamp"/);
    expect(LAYOUT).toMatch(/platformStampScript\(densityV3Enabled\(\)\)/);
    expect(LAYOUT).toMatch(/__html: PLATFORM_STAMP/);
    const head = LAYOUT.slice(LAYOUT.indexOf("<head>"), LAYOUT.indexOf("</head>"));
    expect(head).toContain("PLATFORM_STAMP");
  });

  it("platform-stamp.ts has no React import", () => {
    const stamp = readLf("lib/platform-stamp.ts");
    expect(stamp).not.toMatch(/from "react"/);
  });
});

describe("reading the stamp back", () => {
  const el = (attrs: Record<string, string>) => ({
    getAttribute: (name: string) => attrs[name] ?? null,
  });

  it("reads valid stamps and defaults anything else", () => {
    expect(
      readPlatformStamp(el({ "data-shell": "tauri", "data-os": "win", "data-density": "compact" })),
    ).toEqual({ shell: "tauri", os: "win", density: "compact", isDesktopShell: true });
    expect(readPlatformStamp(el({}))).toEqual(SERVER_PLATFORM);
    expect(readPlatformStamp(el({ "data-shell": "x", "data-density": "huge" }))).toEqual(
      SERVER_PLATFORM,
    );
    expect(readPlatformStamp(null)).toEqual(SERVER_PLATFORM);
  });

  it("lib/platform exports usePlatform and setDensity next to the re-exported rules", () => {
    expect(typeof platform.usePlatform).toBe("function");
    expect(typeof platform.setDensity).toBe("function");
    expect(platform.resolveDensity).toBe(resolveDensity);
    expect(platform.modKeyLabel(true)).toBe("⌘");
    expect(platform.modKeyLabel(false)).toBe("Ctrl");
  });
});

describe("globals.css answers every stamp", () => {
  it("has a token block per density and the shell/OS variants", () => {
    expect(CSS).toMatch(/:root,\n\[data-density="default"\] \{/);
    expect(CSS).toMatch(/\n\[data-density="compact"\] \{/);
    expect(CSS).toMatch(/\n\[data-density="comfortable"\] \{/);
    expect(CSS).toMatch(/@custom-variant compact /);
    expect(CSS).toMatch(
      /@custom-variant shell-win \(&:where\(\s*\[data-shell="tauri"\]\[data-os="win"\]/,
    );
    expect(CSS).toMatch(/@custom-variant os-mac /);
  });
});
