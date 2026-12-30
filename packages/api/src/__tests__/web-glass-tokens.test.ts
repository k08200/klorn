// Pins the Klorn glass palette (packages/web/src/app/glass.css) that every
// screen of the web app — and the Windows app, which loads it — paints with.
// glass.css re-tints the globals.css tokens in the site's blue
// (website/subpage.css). Before 2026-12-22 it re-tinted only the legacy ramp
// (ink-mid / ink-soft / ink-dim / line), so the v3 tokens the new shell uses
// (ink-2, ink-3, hairline, hover, selected, state-info) stayed neutral grey
// and sky: a v3 screen and a legacy one read as two products side by side.
// The web package has no DOM runner, so the values are read out of the CSS.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, parseHex } from "../../../web/src/lib/contrast";

const WEB = resolve(__dirname, "../../../web/src");
const read = (path: string) => readFileSync(resolve(WEB, path), "utf8").replace(/\r\n/g, "\n");
const GLASS = read("app/glass.css");
const GLOBALS = read("app/globals.css");

function block(src: string, selector: string): string {
  const start = src.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  return src.slice(start, src.indexOf("}", start));
}

function value(src: string, name: string): string | null {
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(src);
  return m ? m[1].trim() : null;
}

const LIGHT = block(GLASS, ":root:not(.dark)");
const DARK = block(GLASS, ":root.dark");
const ROOT = block(GLOBALS, "\n:root");

/** A token as glass paints it: the glass override, else the globals value. */
function light(name: string): string {
  const v = value(LIGHT, name) ?? value(ROOT, name);
  if (!v) throw new Error(`--${name} missing`);
  return v;
}
function dark(name: string): string {
  const v = value(DARK, name);
  if (!v) throw new Error(`--${name} missing from the dark glass block`);
  return v;
}

const ratio = (a: string, b: string) => contrastRatio(parseHex(a), parseHex(b));

const V3_TOKENS = [
  "ink-2",
  "ink-3",
  "hairline",
  "hairline-control",
  "hover",
  "pressed",
  "selected",
  "state-info-bg",
  "state-info-line",
  "state-info-ink",
];
const LEGACY_LEFTOVERS = ["ink-strong", "ink-muted", "line-soft", "line-strong"];

describe("glass re-tints every ink and line token, not just the legacy ramp", () => {
  it("light: the v3 ramp, overlays and info state are glass values", () => {
    for (const name of [...V3_TOKENS, ...LEGACY_LEFTOVERS]) {
      expect(value(LIGHT, name), name).not.toBeNull();
    }
  });

  it("dark: the same set, plus ink and the filled accent", () => {
    for (const name of [...V3_TOKENS, ...LEGACY_LEFTOVERS, "ink", "accent-solid"]) {
      expect(value(DARK, name), name).not.toBeNull();
    }
  });

  it("light ink-2 / ink-3 are the site's (website/subpage.css)", () => {
    const site = read("../../../website/subpage.css");
    expect(light("ink-2")).toBe(value(site, "ink-2"));
    expect(light("ink-3")).toBe(value(site, "ink-3"));
  });

  it("the overlays and the selected wash are cut from the glass accent, not sky", () => {
    const accent = light("accent-deep").slice(1);
    for (const name of ["hover", "pressed", "selected"]) {
      expect(light(name).toLowerCase(), name).toMatch(new RegExp(`^#${accent}[0-9a-f]{2}$`, "i"));
    }
    expect(light("state-info-ink")).toBe(light("accent-deep"));
  });
});

describe("every glass text ink clears AA on every glass surface", () => {
  const INKS = [
    "ink",
    "ink-strong",
    "ink-2",
    "ink-3",
    "ink-muted",
    "accent-deep",
    "state-info-ink",
  ];

  it("light", () => {
    const surfaces = [
      "surface-panel",
      "surface-app",
      "surface-shell",
      "surface-raised",
      "surface-hover",
      "surface-inset",
      "state-info-bg",
    ].map(light);
    for (const ink of INKS) {
      for (const surface of surfaces) {
        expect(ratio(light(ink), surface), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("dark", () => {
    const surfaces = [
      "surface-app",
      "surface-shell",
      "surface-panel",
      "surface-canvas",
      "surface-raised",
      "surface-elevated",
      "surface-hover",
      "surface-inset",
      "state-info-bg",
    ].map(dark);
    for (const ink of INKS) {
      for (const surface of surfaces) {
        expect(ratio(dark(ink), surface), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("a filled accent control keeps its label readable in both themes", () => {
    expect(ratio(light("accent-solid-ink"), light("accent-solid"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(dark("accent-solid-ink"), dark("accent-solid"))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("screens sit on the shared glass surfaces (2026-12-22 polish)", () => {
  it("Today's cards are the glass panel: the elevated shadow on a hairline", () => {
    const card =
      /export const CARD_CLASS =\s*"([^"]+)"/.exec(read("app/today/block.tsx"))?.[1] ?? "";
    expect(card).toMatch(/\bpanel-elevated\b/);
    expect(card).toMatch(/\bborder border-hairline\b/);
    expect(card).not.toMatch(/shadow-\[/);
    // .panel-elevated sets box-shadow outside any layer, so it erases a
    // Tailwind ring (also a box-shadow): the card would lose its outline.
    for (const path of ["app/today/block.tsx", "app/today/push-brief-card.tsx"]) {
      expect(read(path)).not.toMatch(/panel-elevated[^"]*\bring-/);
    }
  });

  it("the content panel is flush with the window, on one sheet of glass", () => {
    const panel = /className="([^"]*\bpr-safe\b[^"]*)"/.exec(
      read("components/shell-v3/shell-v3.tsx"),
    )?.[1];
    expect(panel).toMatch(/shell-wide:rounded-l-card/);
    expect(panel).not.toMatch(/shell-wide:m[xytrbl]?-/);
    expect(block(GLASS, ".glass-workspace > .pr-safe")).not.toMatch(/margin/);
    // The bare sky behind the panel's corners read as a stray blue wedge.
    expect(GLASS).toMatch(/:has\(> \.pr-safe\) \{\s*background: var\(--c-glass\), var\(--c-sky\);/);
  });

  it("monospace is for code only: a listbox hint ('Needs reconnect') is sans", () => {
    const hint = /\{option\.hint && \(\s*<span className="([^"]+)"/.exec(
      read("components/ui/listbox.tsx"),
    )?.[1];
    expect(hint).toBeDefined();
    expect(hint).not.toMatch(/font-mono/);
    expect(read("app/not-found.tsx")).not.toMatch(/font-mono/);
  });

  it("the Assistant page draws the reader's message as the panel does: accent wash, ink text", () => {
    const bubble = /const HUB_USER_BUBBLE =\s*"([^"]+)"/.exec(read("app/chat/chat-view.tsx"))?.[1];
    expect(bubble).toMatch(/\bbg-accent-solid\/10\b/);
    expect(bubble).toMatch(/\btext-ink\b/);
    expect(bubble).not.toMatch(/text-accent-solid-ink/);
  });

  it("the success toast uses the ok state tokens, not a raw green slab", () => {
    const toast = read("components/ui/toast.tsx");
    expect(toast).not.toMatch(/bg-green-\d/);
    expect(toast).toMatch(/bg-state-ok-bg text-state-ok-ink/);
  });

  it("a failed calendar range load offers the retry", () => {
    const cal = read("components/calendar/calendar-v2.tsx");
    const at = cal.indexOf("{eventsQuery.isError && (");
    expect(at).toBeGreaterThan(-1);
    expect(cal.slice(at, at + 600)).toMatch(/onClick=\{\(\) => void eventsQuery\.refetch\(\)\}/);
  });

  it("settings: the current section is the selected wash, and its title is the page role", () => {
    expect(read("app/settings/_sections/settings-nav.tsx")).toMatch(
      /active\s*\?\s*"bg-selected font-medium text-accent-deep"/,
    );
    expect(read("app/settings/_sections/section-header.tsx")).toMatch(
      /<h1 className="text-role-page/,
    );
  });
});
