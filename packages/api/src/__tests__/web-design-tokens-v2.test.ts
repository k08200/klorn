// Pins the web side of Design Language v2 (docs/design/design-language-v2.md)
// and its v3 additions (docs/design/redesign-2026-12/platform-design-system.md
// §3: density modes, interaction-state tokens, forced colors, retirements).
// The web package has no unit-test runner, so — like web-lane-chip-contrast —
// the values are read out of globals.css and the ui primitives themselves:
// retuning a token re-runs these checks instead of trusting a comment.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, parseHex } from "../../../web/src/lib/contrast";

const WEB = resolve(__dirname, "../../../web/src");
// Normalised to LF so a Windows (core.autocrlf) checkout matches the same blocks.
const CSS = readFileSync(resolve(WEB, "app/globals.css"), "utf8").replace(/\r\n/g, "\n");
const UI_DIR = resolve(WEB, "components/ui");
const UI = readdirSync(UI_DIR)
  .filter((f) => f.endsWith(".tsx"))
  .map((f) => ({ file: f, src: readFileSync(resolve(UI_DIR, f), "utf8") }));

function block(selector: string): string {
  const start = CSS.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block in globals.css`);
  return CSS.slice(start, CSS.indexOf("\n}", start + 1));
}

function value(src: string, name: string): string {
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(src);
  if (!m) throw new Error(`--${name} missing`);
  return m[1].trim().replace(/\s+/g, " ");
}

/** A px design value as the rem the CSS states (16px root). */
const rem = (px: number) => `${px / 16}rem`;

const ROOT = block(":root");
const DARK = block(".dark");
const THEME = block("@theme");

describe("v2 colour tokens", () => {
  it("light: canvas, surface, ink, ink-2, ink-3, accent", () => {
    expect(value(ROOT, "surface-app")).toBe("#fafafa"); // canvas
    expect(value(ROOT, "surface-canvas")).toBe("#ffffff"); // surface
    expect(value(ROOT, "ink")).toBe("#0b0d12");
    expect(value(ROOT, "ink-2")).toBe("#3b4250");
    expect(value(ROOT, "ink-3")).toBe("#5b6270");
    expect(value(ROOT, "accent-solid")).toBe("#0369a1");
  });

  it("dark: canvas, surface, raised, ink, ink-2, accent", () => {
    expect(value(DARK, "surface-app")).toBe("#0a0a0b");
    expect(value(DARK, "surface-canvas")).toBe("#141416");
    expect(value(DARK, "surface-elevated")).toBe("#1c1c1f");
    expect(value(DARK, "surface-raised")).toBe("#1c1c1f");
    expect(value(DARK, "ink")).toBe("#f4f4f6");
    expect(value(DARK, "ink-2")).toBe("#a2a2ad");
    expect(value(DARK, "accent-solid")).toBe("#38bdf8");
  });

  it("lane dot inks are unchanged", () => {
    expect(value(ROOT, "tier-push-ink")).toBe("#be123c");
    expect(value(ROOT, "tier-meeting-ink")).toBe("#4f46e5");
    expect(value(ROOT, "tier-queue-ink")).toBe("#b45309");
    expect(value(ROOT, "tier-info-ink")).toBe("#0e7490");
    expect(value(ROOT, "tier-silent-ink")).toBe("#57534e");
  });

  // The ink ramp must hold AA on the lightest/darkest surface a text line can
  // sit on (the hover surface), not just on the canvas.
  for (const [theme, src] of [
    ["light", ROOT],
    ["dark", DARK],
  ] as const) {
    for (const ink of ["ink", "ink-2", "ink-3"]) {
      it(`${theme} ${ink} clears 4.5:1 on every neutral surface`, () => {
        const surfaces = ["surface-app", "surface-canvas", "surface-raised", "surface-hover"];
        const worst = Math.min(
          ...surfaces.map((s) => contrastRatio(parseHex(value(src, ink)), parseHex(value(src, s)))),
        );
        expect(worst).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

describe("v2 radius, depth, motion", () => {
  it("radius: 6 chip · 10 control · 16 card · 24 sheet", () => {
    expect(value(THEME, "radius-chip")).toBe("6px");
    expect(value(THEME, "radius-control")).toBe("10px");
    expect(value(THEME, "radius-card")).toBe("16px");
    expect(value(THEME, "radius-sheet")).toBe("24px");
  });

  it("depth: hairline, menu and sheet shadows — and no other shadow tokens", () => {
    expect(value(ROOT, "hairline")).toBe("rgba(10, 14, 20, 0.08)");
    expect(value(THEME, "shadow-menu")).toBe(
      "0 1px 2px rgba(10, 14, 20, 0.06), 0 4px 12px -4px rgba(10, 14, 20, 0.1)",
    );
    expect(value(THEME, "shadow-sheet")).toBe("0 12px 32px -8px rgba(10, 14, 20, 0.18)");
    const shadowTokens = [...THEME.matchAll(/--shadow-([\w-]+):/g)].map((m) => m[1]).sort();
    expect(shadowTokens).toEqual(["menu", "sheet"]);
  });

  it("motion: 120 state · 200 move · 320 sheet on one curve", () => {
    expect(value(ROOT, "motion-state")).toBe("120ms");
    expect(value(ROOT, "motion-move")).toBe("200ms");
    expect(value(ROOT, "motion-sheet")).toBe("320ms");
    expect(value(block("@theme inline"), "ease-fluid")).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
  });

  it("reduced motion is instant", () => {
    const rm = CSS.slice(CSS.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(rm).toMatch(/transition-duration:\s*0\.01ms !important/);
    expect(rm).toMatch(/animation-duration:\s*0\.01ms !important/);
  });
});

describe("v2 type roles (web column)", () => {
  const ROLES = {
    page: 34,
    title: 22,
    head: 17,
    body: 15,
    label: 13,
    meta: 13,
    caption: 12,
    mono: 13,
  } as const;
  // Sizes are rem so they follow the browser's text size; at the default
  // 16px root each one is exactly its px design value.
  for (const [role, px] of Object.entries(ROLES)) {
    it(`text-role-${role} is ${px}px at a 16px root (${rem(px)})`, () => {
      expect(value(THEME, `text-role-${role}`)).toBe(rem(px));
      expect(value(THEME, `text-role-${role}--line-height`)).toMatch(/^\d+(?:\.\d+)?rem$/);
    });
  }

  // role-meta is role-label at regular weight — it replaced
  // `text-role-label font-normal`, so it must render exactly that.
  it("text-role-meta is text-role-label at weight 400", () => {
    expect(value(THEME, "text-role-meta")).toBe(value(THEME, "text-role-label"));
    expect(value(THEME, "text-role-meta--line-height")).toBe(
      value(THEME, "text-role-label--line-height"),
    );
    expect(value(THEME, "text-role-meta--font-weight")).toBe("400");
    expect(value(THEME, "text-role-label--font-weight")).toBe("500");
    expect(THEME).not.toMatch(/--text-role-(?:label|meta)--letter-spacing/);
  });
});

describe("v2 type roles (phone column)", () => {
  /** The `:root` overrides inside one top-level @media block. */
  function media(query: string): string {
    const start = CSS.indexOf(`\n@media ${query} {`);
    if (start < 0) throw new Error(`no @media ${query} block in globals.css`);
    return CSS.slice(start, CSS.indexOf("\n}", start + 1));
  }
  const PHONE = media("(width < 37.5rem)");
  const COVER = media("(width < 22.5rem)");

  it("below 600px: page 22 · title 19 · head 16 · meta 12.5", () => {
    expect(value(PHONE, "text-role-page")).toBe(rem(22));
    expect(value(PHONE, "text-role-title")).toBe(rem(19));
    expect(value(PHONE, "text-role-head")).toBe(rem(16));
    expect(value(PHONE, "text-role-meta")).toBe(rem(12.5));
    for (const role of ["page", "title", "head", "meta"]) {
      expect(value(PHONE, `text-role-${role}--line-height`)).toMatch(/^\d+(?:\.\d+)?rem$/);
    }
  });

  it("body, label, caption and mono keep their desktop size on a phone", () => {
    expect(PHONE).not.toMatch(/--text-role-(?:body|label|caption|mono)\b/);
  });

  it("below 360px only the page role drops again, to 20", () => {
    expect(value(COVER, "text-role-page")).toBe(rem(20));
    expect(COVER).not.toMatch(/--text-role-(?!page\b)/);
  });

  it("the phone scale steps on the rail breakpoint (600px), before the cover step", () => {
    expect(CSS).toMatch(/--breakpoint-rail:\s*37\.5rem;/);
    expect(CSS.indexOf("\n@media (width < 37.5rem) {")).toBeLessThan(
      CSS.indexOf("\n@media (width < 22.5rem) {"),
    );
  });
});

describe("ui primitives sit on the v2 system", () => {
  const MIGRATED = [
    "button.tsx",
    "input.tsx",
    "menu.tsx",
    "sheet.tsx",
    "segmented-control.tsx",
    "listbox.tsx",
    "lane-chip.tsx",
    // The state surfaces every screen shares (2026-12-22 glass polish).
    "error-alert.tsx",
    "loading-state.tsx",
    "empty-state.tsx",
    "tabs.tsx",
    "status-chip.tsx",
    "toast.tsx",
  ];

  it("no shadow other than shadow-menu / shadow-sheet in components/ui", () => {
    const offenders = UI.flatMap(({ file, src }) =>
      [...src.matchAll(/(?<![\w-])shadow-(?!menu\b|sheet\b|none\b)[\w[\]/.-]+/g)].map(
        (m) => `${file}: ${m[0]}`,
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("migrated primitives use only the v2 type roles", () => {
    const offenders = UI.filter(({ file }) => MIGRATED.includes(file)).flatMap(({ file, src }) =>
      [
        ...src.matchAll(
          /(?<![\w-])text-(?:display|title|head|body|label|caption|xs|sm|base|lg|xl)(?![\w-])/g,
        ),
      ].map((m) => `${file}: ${m[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  it("migrated primitives use only the radius roles (no rounded-sm / md / lg / xl / [Npx])", () => {
    const offenders = UI.filter(({ file }) => MIGRATED.includes(file)).flatMap(({ file, src }) =>
      [
        ...src.matchAll(
          /(?<![\w-])rounded-(?:[trblse]{1,2}-)?(?:sm|md|lg|xl|2xl|3xl|\[\d+px\])(?![\w-])/g,
        ),
      ].map((m) => `${file}: ${m[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  it("migrated primitives use the v2 motion steps (no 160ms exit)", () => {
    const offenders = UI.filter(({ file }) => MIGRATED.includes(file)).flatMap(({ file, src }) =>
      [...src.matchAll(/duration-160|motion-exit|motion-enter/g)].map((m) => `${file}: ${m[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  it("the lane chip is a chip: radius-chip", () => {
    const chip = UI.find((u) => u.file === "lane-chip.tsx")?.src ?? "";
    expect(chip).toMatch(/rounded-chip\b/);
  });
});

describe("v3 interaction-state tokens (§3.1)", () => {
  it("light: hover / pressed overlays, a 10% accent selected wash, the scrim", () => {
    expect(value(ROOT, "hover")).toBe("rgba(11, 13, 18, 0.04)");
    expect(value(ROOT, "pressed")).toBe("rgba(11, 13, 18, 0.08)");
    expect(value(ROOT, "selected")).toBe("rgba(3, 105, 161, 0.1)");
    expect(value(ROOT, "selected-strong")).toBe("var(--accent-solid)");
    expect(value(ROOT, "focus")).toBe("var(--accent-solid)");
    expect(value(ROOT, "scrim")).toBe("rgba(10, 14, 20, 0.4)");
  });

  it("dark: white overlays, an 18% accent wash, a deeper scrim", () => {
    expect(value(DARK, "hover")).toBe("rgba(255, 255, 255, 0.06)");
    expect(value(DARK, "pressed")).toBe("rgba(255, 255, 255, 0.1)");
    expect(value(DARK, "selected")).toBe("rgba(56, 189, 248, 0.18)");
    expect(value(DARK, "scrim")).toBe("rgba(0, 0, 0, 0.55)");
  });

  it("each is a utility, and the focus ring reads --focus", () => {
    const inline = block("@theme inline");
    for (const name of ["hover", "pressed", "selected", "selected-strong", "focus", "scrim"]) {
      expect(value(inline, `color-${name}`)).toBe(`var(--${name})`);
    }
    const ring = CSS.slice(CSS.indexOf("\n.focus-ring:focus-visible {"));
    expect(ring).toMatch(/^\n\.focus-ring:focus-visible \{[^}]*outline: 2px solid var\(--focus\);/);
  });
});

describe("v3 density modes (§3.3)", () => {
  const DEFAULT = block(':root,\n[data-density="default"]');
  const COMPACT = block('[data-density="compact"]');
  const COMFORTABLE = block('[data-density="comfortable"]');
  const TABLE = {
    "control-h": ["36px", "32px", "44px"],
    "control-h-sm": ["28px", "24px", "32px"],
    "control-hit-sm": ["32px", "28px", "44px"],
    "row-h-mail": ["64px", "52px", "64px"],
    "row-h-mail-1": ["64px", "36px", "64px"],
    "row-h-list": ["40px", "28px", "44px"],
    "sidebar-item-h": ["36px", "28px", "44px"],
    "pane-pad": ["24px", "16px", "24px"],
    "sidebar-w": ["240px", "220px", "240px"],
    "list-w": ["400px", "360px", "400px"],
  } as const;

  for (const [token, [def, compact, comfortable]] of Object.entries(TABLE)) {
    it(`--${token}: default ${def} · compact ${compact} · comfortable ${comfortable}`, () => {
      expect(value(DEFAULT, token)).toBe(def);
      expect(value(COMPACT, token)).toBe(compact);
      expect(value(COMFORTABLE, token)).toBe(comfortable);
    });
  }

  it("compact's smallest target still clears WCAG 2.5.8 (24px)", () => {
    expect(Number.parseInt(value(COMPACT, "control-h-sm"), 10)).toBeGreaterThanOrEqual(24);
    expect(Number.parseInt(value(COMPACT, "control-hit-sm"), 10)).toBeGreaterThanOrEqual(24);
  });

  it("a coarse pointer gets 44px targets in every mode, after the mode blocks", () => {
    const at = CSS.indexOf("\n@media (pointer: coarse) {");
    expect(at).toBeGreaterThan(CSS.indexOf('\n[data-density="comfortable"] {'));
    const coarse = CSS.slice(at, CSS.indexOf("\n}", at + 1));
    expect(coarse).toMatch(/:root,\s*\[data-density\] \{/);
    for (const token of ["control-h", "control-hit-sm", "row-h-list", "sidebar-item-h"]) {
      expect(value(coarse, token)).toBe("44px");
    }
  });

  it("every size is a spacing utility (h-control, min-h-row-list, w-sidebar, …)", () => {
    const inline = block("@theme inline");
    const map = {
      control: "control-h",
      "control-sm": "control-h-sm",
      "hit-sm": "control-hit-sm",
      "row-mail": "row-h-mail",
      "row-mail-1": "row-h-mail-1",
      "row-list": "row-h-list",
      "sidebar-item": "sidebar-item-h",
      pane: "pane-pad",
      sidebar: "sidebar-w",
      list: "list-w",
    };
    for (const [utility, token] of Object.entries(map)) {
      expect(value(inline, `spacing-${utility}`)).toBe(`var(--${token})`);
    }
  });

  it("compact type (§3.2 desktop column) applies to fine pointers only, before the phone scale", () => {
    const at = CSS.indexOf("\n@media (pointer: fine) {");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(CSS.indexOf("\n@media (width < 37.5rem) {"));
    const fine = CSS.slice(at, CSS.indexOf("\n}", at + 1));
    const px = { page: 26, title: 20, head: 15, body: 14, meta: 12, mono: 12 };
    for (const [role, size] of Object.entries(px)) {
      expect(value(fine, `text-role-${role}`)).toBe(rem(size));
    }
    // label (13) and caption (12) keep their size; nothing drops below 12px.
    expect(fine).not.toMatch(/--text-role-(?:label|caption)\b/);
  });
});

describe("v3 forced colors (§3.1)", () => {
  const at = CSS.indexOf("@media (forced-colors: active) {");
  const forced = CSS.slice(at, CSS.indexOf("\n}", at));

  it("focus is Highlight; a selected item is Highlight / HighlightText", () => {
    expect(forced).toMatch(/:focus-visible \{\s*outline: 2px solid Highlight;/);
    expect(forced).toMatch(
      /\[aria-selected="true"\],\s*\[data-selected="true"\] \{\s*background-color: Highlight;\s*color: HighlightText;/,
    );
  });

  it("lane chips get a CanvasText border; decoration goes", () => {
    expect(forced).toMatch(/\.lane-chip \{\s*border: 1px solid CanvasText;/);
    expect(forced).toMatch(/\[class\*="bg-gradient-"\] \{\s*background-image: none;/);
    expect(forced).toMatch(/\.tier-plane-push,[\s\S]*box-shadow: none;/);
  });
});

describe("v3 retirements (§3.1)", () => {
  it("the AUTO lane, the brand-cream set and the P1 motion names are gone", () => {
    const declared = [...CSS.matchAll(/(--[\w-]+):/g)].map((m) => m[1]);
    for (const gone of [
      "--tier-auto-ink",
      "--color-tier-auto",
      "--color-tier-auto-ink",
      "--color-brand-cream",
      "--color-brand-cream-soft",
      "--color-brand-ink",
      "--color-brand-ink-soft",
      "--motion-enter",
      "--motion-exit",
    ]) {
      expect(declared).not.toContain(gone);
    }
    expect(CSS).not.toMatch(/\.tier-plane-auto\b/);
    expect(CSS).not.toMatch(/var\(--motion-(?:enter|exit)/);
  });

  it("the guard allows the burn-down tokens nowhere new and the removed ones nowhere", () => {
    const guard = readFileSync(
      resolve(__dirname, "../../../../.github/scripts/check-design-tokens.mjs"),
      "utf8",
    );
    expect(guard).toMatch(/id: "retired-token",/);
    expect(guard).toMatch(
      /ink-\(\?:strong\|soft\|mid\|dim\|muted\)\|line\(\?:-soft\|-strong\)\?\|surface-\(\?:hover\|inset\|raised\)\|accent-\(\?:light\|muted\|dim\)/,
    );
    for (const id of ["retired-token-gone", "retired-auto-lane"]) {
      const rule = guard.slice(guard.indexOf(`id: "${id}",`));
      expect(rule.slice(0, rule.indexOf("},"))).toMatch(/zeroAllowance: true/);
    }
  });
});
