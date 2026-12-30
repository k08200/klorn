// Pins the Design System v3 primitives in packages/web/src/components/ui
// (docs/design/redesign-2026-12/platform-design-system.md §3.8): Tooltip,
// Kbd, ContextMenu, Checkbox, SplitPane, Toolbar and Dialog, plus the moved
// Toast and the Menu item height. The web package has no DOM test runner, so
// — like web-design-tokens-v2 — the accessibility contract is read out of the
// source (roles, aria-* attributes, keyboard handling) and the pure helpers
// each primitive exports are exercised directly.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hotkeyCaps } from "../../../web/src/lib/hotkeys";

const WEB = resolve(__dirname, "../../../web/src");
// Normalised to LF so a Windows (core.autocrlf) checkout reads the same source.
const read = (path: string) => readFileSync(resolve(WEB, path), "utf8").replace(/\r\n/g, "\n");
const UI = (name: string) => read(`components/ui/${name}.tsx`);

/** Source without comments, so a contract is met by code, not by its doc. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("primitive logic is shared, not copied", () => {
  it("each primitive imports its pure helpers from ui/primitive-logic", () => {
    for (const name of ["kbd", "tooltip", "context-menu", "split-pane", "toolbar"]) {
      expect(UI(name)).toMatch(/from "\.\/primitive-logic";/);
    }
  });
});

describe("Kbd", () => {
  const src = code(UI("kbd"));

  it("is an outer <kbd> with visual caps hidden from AT, plus a spoken form", () => {
    expect(src).toMatch(/<kbd className=/);
    expect(src).toMatch(/aria-hidden="true"/);
    expect(src).toMatch(/className="sr-only">\{spokenKeys\(keys, isMac\)\}/);
  });

  it("renders per OS through hotkeyCaps and usePlatform", () => {
    expect(src).toMatch(/usePlatform\(\)\.os === "mac"/);
    expect(src).toMatch(/hotkeyCaps\(keys, isMac\)/);
  });

  it("spokenKeys says modifier names and sequences", async () => {
    const { spokenKeys } = await import("../../../web/src/components/ui/primitive-logic");
    expect(spokenKeys("mod+shift+k", true)).toBe("Command+Shift+K");
    expect(spokenKeys("mod+shift+k", false)).toBe("Ctrl+Shift+K");
    expect(spokenKeys("g m", false)).toBe("G then M");
    expect(spokenKeys("alt+mod+k", true)).toBe("Option+Command+K");
  });
});

describe("hotkeyCaps renders per OS (§6)", () => {
  it("uses Apple modifier symbols on a Mac and names elsewhere", () => {
    expect(hotkeyCaps("mod+shift+k", true)).toEqual(["⌘", "⇧", "K"]);
    expect(hotkeyCaps("mod+shift+k", false)).toEqual(["Ctrl", "Shift", "K"]);
    expect(hotkeyCaps("ctrl+mod+1", true)).toEqual(["⌃", "⌘", "1"]);
    expect(hotkeyCaps("ctrl+alt+k", false)).toEqual(["Ctrl", "Alt", "K"]);
    expect(hotkeyCaps("mod+Enter", true)).toEqual(["⌘", "↩"]);
    expect(hotkeyCaps("mod+Enter", false)).toEqual(["Ctrl", "Enter"]);
  });
});

describe("Tooltip", () => {
  const src = code(UI("tooltip"));

  it("is a role=tooltip bubble that describes its trigger", () => {
    expect(src).toMatch(/role="tooltip"/);
    expect(src).toMatch(/"aria-describedby": \[props\["aria-describedby"\], id\]/);
  });

  it("names a nameless trigger with its label", () => {
    expect(src).toMatch(/"aria-label": named \? props\["aria-label"\] : label/);
  });

  it("opens after 500ms on hover, at once on keyboard focus, never on touch", async () => {
    const { TOOLTIP_DELAY_MS } = await import("../../../web/src/components/ui/primitive-logic");
    expect(TOOLTIP_DELAY_MS).toBe(500);
    expect(src).toMatch(/pointerType === "touch"\) return/);
    expect(src).toMatch(/matches\(":focus-visible"\)/);
  });

  it("is dismissible (Escape), hoverable and persistent (WCAG 1.4.13)", () => {
    expect(src).toMatch(/event\.key === "Escape"\) setOpen\(false\)/);
    // The bubble is inside the hover wrapper, so moving onto it keeps it open.
    expect(src).toMatch(/onPointerLeave=\{hide\}/);
    expect(src).toMatch(/pointer-events-auto/);
  });

  it("shows the shortcut as a Kbd", () => {
    expect(src).toMatch(/shortcut && <Kbd keys=\{shortcut\}/);
  });
});

describe("ContextMenu", () => {
  const src = code(UI("context-menu"));

  it("is a role=menu, labelled, reusing Menu's rows and keyboard", () => {
    expect(src).toMatch(/role="menu"/);
    expect(src).toMatch(/aria-label=\{heading \? undefined : label\}/);
    expect(src).toMatch(/aria-labelledby=\{heading \? headingId : undefined\}/);
    expect(src).toMatch(/handleMenuKeyDown\(event, items\(\), close\)/);
    expect(src).toMatch(/<MenuRow /);
    expect(src).toMatch(/role="group"/);
  });

  it("opens on right-click and on Shift+F10 / the Menu key", async () => {
    expect(src).toMatch(/onContextMenu=\{onContextMenu\}/);
    const { isContextMenuKey, clampToViewport } = await import(
      "../../../web/src/components/ui/primitive-logic"
    );
    expect(isContextMenuKey({ key: "F10", shiftKey: true })).toBe(true);
    expect(isContextMenuKey({ key: "ContextMenu", shiftKey: false })).toBe(true);
    expect(isContextMenuKey({ key: "F10", shiftKey: false })).toBe(false);
    expect(isContextMenuKey({ key: "Enter", shiftKey: true })).toBe(false);
    const viewport = { width: 1000, height: 800 };
    const size = { width: 240, height: 300 };
    expect(clampToViewport({ x: 100, y: 100 }, size, viewport)).toEqual({ x: 100, y: 100 });
    expect(clampToViewport({ x: 990, y: 790 }, size, viewport)).toEqual({ x: 752, y: 492 });
    expect(clampToViewport({ x: -5, y: -5 }, size, viewport)).toEqual({ x: 8, y: 8 });
  });

  it("returns focus on close and keeps its events off the row underneath", () => {
    expect(src).toMatch(/returnFocusRef\.current\?\.focus\(\)/);
    expect(src).toMatch(/event\.stopPropagation\(\);\s*handleMenuKeyDown/);
    expect(src).toMatch(/onClick=\{\(event\) => event\.stopPropagation\(\)\}/);
  });
});

describe("Menu (v3)", () => {
  const src = code(UI("menu"));

  it("items follow the density token, not a fixed 44px", () => {
    expect(src).toMatch(/min-h-row-list/);
    expect(src).not.toMatch(/min-h-11/);
  });

  it("an item shows its shortcut as a Kbd and a destructive item reads as danger", () => {
    expect(src).toMatch(/item\.shortcut && <Kbd keys=\{item\.shortcut\}/);
    expect(src).toMatch(/item\.destructive \? "text-state-danger-ink"/);
  });

  it("keeps the ARIA menu roles", () => {
    expect(src).toMatch(/aria-haspopup="menu"/);
    expect(src).toMatch(/role="menuitemradio" aria-checked=\{checked\}/);
    expect(src).toMatch(/role="menuitemcheckbox" aria-checked=\{checked\}/);
  });
});

describe("Checkbox", () => {
  const src = code(UI("checkbox"));

  it("is a native labelled checkbox with a mixed state", () => {
    expect(src).toMatch(/type="checkbox"/);
    expect(src).toMatch(/<label\s+htmlFor=\{id\}/);
    expect(src).toMatch(/\.indeterminate = indeterminate && !checked/);
    expect(src).toMatch(/aria-describedby=\{description \? descriptionId/);
  });

  it("has a density-sized hit area and the focus ring", () => {
    expect(src).toMatch(/min-h-hit-sm min-w-hit-sm/);
    expect(src).toMatch(/focus-ring/);
  });
});

describe("SplitPane", () => {
  const src = code(UI("split-pane"));

  it("is a focusable vertical window splitter with a value", () => {
    expect(src).toMatch(/role="separator"/);
    expect(src).toMatch(/aria-orientation="vertical"/);
    for (const attr of [
      "aria-label={label}",
      // The pane the divider sizes: the start pane, or the end pane with anchor="end".
      "aria-controls={sizedId}",
      "aria-valuenow={shown}",
      "aria-valuemin={min}",
      "aria-valuemax={max}",
      "tabIndex={0}",
    ]) {
      expect(src).toContain(attr);
    }
  });

  it('names whichever pane it sizes: start by default, end with anchor="end"', () => {
    expect(src).toMatch(/anchor = "start"/);
    // The controlled id sits on the sized pane, nowhere else.
    expect(src.match(/id: sizedId/g)).toHaveLength(1);
    expect(src).toMatch(/if \(side !== anchor \|\| folded\)/);
    expect(src).toMatch(/splitSizeAt\(/);
    expect(src).toMatch(/keyResize\(splitKeyFor\(event\.key, anchor\)/);
  });

  it("drags with pointer capture, resets on double-click, remembers the width", () => {
    expect(src).toMatch(/setPointerCapture\(event\.pointerId\)/);
    expect(src).toMatch(/onDoubleClick=/);
    expect(src).toMatch(/localStorage\.setItem\(SPLIT_STORAGE_PREFIX \+ key/);
  });

  it("the keyboard does everything a drag does (WCAG 2.5.7)", async () => {
    const m = await import("../../../web/src/components/ui/primitive-logic");
    const bounds = { min: 280, max: 560, defaultSize: 360 };
    expect(m.SPLIT_STORAGE_PREFIX).toBe("klorn.split.");
    expect(m.keyResize("ArrowLeft", false, 360, bounds)).toBe(344);
    expect(m.keyResize("ArrowRight", true, 360, bounds)).toBe(424);
    expect(m.keyResize("ArrowLeft", true, 300, bounds)).toBe(280);
    expect(m.keyResize("Home", false, 400, bounds)).toBe(280);
    expect(m.keyResize("End", false, 400, bounds)).toBe(560);
    expect(m.keyResize("Enter", false, 500, bounds)).toBe(360);
    expect(m.keyResize("a", false, 400, bounds)).toBeNull();
    expect(m.parseStoredSize("9999", 280, 560)).toBe(560);
    expect(m.parseStoredSize("abc", 280, 560)).toBeNull();
    expect(m.parseStoredSize(null, 280, 560)).toBeNull();
    expect(m.clampSize(300.4, 280, 560)).toBe(300);
  });
});

describe("Toolbar", () => {
  const src = code(UI("toolbar"));

  it("is a labelled horizontal role=toolbar with a roving tabindex", () => {
    expect(src).toMatch(/role="toolbar"/);
    expect(src).toMatch(/aria-label=\{label\}/);
    expect(src).toMatch(/aria-orientation="horizontal"/);
    expect(src).toMatch(/el\.tabIndex = index === active \? 0 : -1/);
  });

  it("arrows wrap, Home/End jump, other keys pass through", async () => {
    const { rovingTarget } = await import("../../../web/src/components/ui/primitive-logic");
    expect(rovingTarget("ArrowRight", 2, 3)).toBe(0);
    expect(rovingTarget("ArrowLeft", 0, 3)).toBe(2);
    expect(rovingTarget("Home", 2, 3)).toBe(0);
    expect(rovingTarget("End", 0, 3)).toBe(2);
    expect(rovingTarget("ArrowDown", 0, 3)).toBeNull();
    expect(rovingTarget("ArrowRight", 0, 0)).toBeNull();
  });
});

describe("Dialog", () => {
  const src = code(UI("dialog"));

  it("is a modal dialog (alertdialog for a destructive confirm), labelled and described", () => {
    expect(src).toMatch(/role=\{alert \? "alertdialog" : "dialog"\}/);
    expect(src).toMatch(/aria-modal="true"/);
    expect(src).toMatch(/aria-labelledby=\{titleId\}/);
    expect(src).toMatch(/aria-describedby=\{description \? descriptionId : undefined\}/);
  });

  it("traps Tab, closes on a plain Escape only as the top overlay, restores focus", () => {
    expect(src).toMatch(/trapTab\(event, panelRef\.current\)/);
    expect(src).toMatch(/isPlainEscape\(event\)/);
    expect(src).toMatch(/modalStack\.isTop\(token\)/);
    expect(src).toMatch(/bodyScrollLock\.acquire\(\)/);
    expect(src).toMatch(/opener\.focus\(\)/);
  });

  it("sits on the v3 scrim and sheet depth", () => {
    expect(src).toMatch(/bg-scrim/);
    expect(src).toMatch(/shadow-sheet/);
    expect(src).toMatch(/rounded-sheet/);
  });
});

describe("Toast moved into the primitives", () => {
  it("lives in components/ui/toast.tsx; the old path only re-exports it", () => {
    expect(existsSync(resolve(WEB, "components/ui/toast.tsx"))).toBe(true);
    const old = code(read("components/toast.tsx"));
    expect(
      old
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim()),
    ).toEqual(['"use client";', 'export { ToastProvider, useToast } from "./ui/toast";']);
    const moved = code(UI("toast"));
    expect(moved).toMatch(/export function ToastProvider/);
    expect(moved).toMatch(/export function useToast/);
  });
});

describe("Icons", () => {
  it("one lucide-react set behind <Icon>: decorative by default, sized 16/20/24", async () => {
    const icon = code(read("components/icons/icon.tsx"));
    expect(icon).toMatch(/aria-hidden=\{label \? undefined : true\}/);
    expect(icon).toMatch(/role=\{label \? "img" : undefined\}/);
    const { ICON_STROKE } = await import("../../../web/src/components/icons/sizes");
    expect(ICON_STROKE).toEqual({ 16: 1.5, 20: 1.75, 24: 1.75 });
    const pkg = JSON.parse(readFileSync(resolve(WEB, "../package.json"), "utf8"));
    expect(pkg.dependencies["lucide-react"]).toBeDefined();
  });

  it("names concepts after the icon map and has no lane icons", async () => {
    const { Icons } = await import("../../../web/src/components/icons/concepts");
    for (const concept of [
      "today",
      "mail",
      "calendar",
      "assistant",
      "approvals",
      "done",
      "later",
    ]) {
      expect(Icons).toHaveProperty(concept);
    }
    const names = Object.keys(Icons).map((n) => n.toLowerCase());
    for (const lane of ["push", "meeting", "queue", "info", "silent"]) {
      expect(names).not.toContain(lane);
    }
  });
});

describe("a split keeps room for the pane beside it", () => {
  it("draws the sized pane narrower, never below its minimum", async () => {
    const { splitRoom } = await import("../../../web/src/components/ui/primitive-logic");
    expect(splitRoom(1200, 480, 280, 640)).toEqual({ max: 640, fits: true });
    expect(splitRoom(824, 480, 280, 640)).toEqual({ max: 344, fits: true });
    expect(splitRoom(760, 480, 280, 640)).toEqual({ max: 280, fits: true });
    expect(splitRoom(759, 480, 280, 640)).toEqual({ max: 280, fits: false });
  });
});
