// Pins the LaneChip v2 label contrast (P2). The web package has no unit-test
// runner, so its pure contrast helper is exercised from here — same
// arrangement as web-tool-labels.test.ts. The token VALUES are read out of
// globals.css itself, so retuning a chip ink, a lane ink (the tint source) or
// a row surface re-runs the measurement instead of trusting a comment.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  composite,
  contrastRatio,
  parseHex,
  relativeLuminance,
} from "../../../web/src/lib/contrast";

const CSS = readFileSync(resolve(__dirname, "../../../web/src/app/globals.css"), "utf8");
const LANES = ["push", "meeting", "queue", "info", "silent"] as const;
// The tint is read from ui/lane-chip.tsx itself: its exported percent and
// every `bg-tier-<lane>-ink/NN` class must agree, and that value is measured.
const CHIP_SRC = readFileSync(
  resolve(__dirname, "../../../web/src/components/ui/lane-chip.tsx"),
  "utf8",
);
const TINT_PERCENT = Number(/LANE_CHIP_TINT_PERCENT = (\d+);/.exec(CHIP_SRC)?.[1]);
const TINT_CLASSES = [...CHIP_SRC.matchAll(/bg-tier-(\w+)-ink\/(\d+)/g)];
const TINT_ALPHA = TINT_PERCENT / 100;
const AA_TEXT = 4.5;

// Every surface a MailRow (and so a chip) can sit on, per theme.
const SURFACES = {
  root: [
    "surface-canvas",
    "surface-app",
    "surface-panel",
    "surface-elevated",
    "surface-raised",
    "surface-hover",
    "state-info-bg",
  ],
  dark: [
    "surface-app",
    "surface-canvas",
    "surface-panel",
    "surface-elevated",
    "surface-raised",
    "surface-hover",
    "state-info-bg",
  ],
} as const;

function block(selector: ":root" | ".dark"): string {
  const start = CSS.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block in globals.css`);
  return CSS.slice(start, CSS.indexOf("\n}", start));
}

function token(src: string, name: string): string {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(src);
  if (!m) throw new Error(`--${name} missing or not #rrggbb`);
  return m[1];
}

describe("contrast helper", () => {
  it("parses #rrggbb and rejects other forms", () => {
    expect(parseHex("#0369a1")).toEqual([3, 105, 161]);
    expect(() => parseHex("#fff")).toThrow();
    expect(() => parseHex("rgb(0,0,0)")).toThrow();
  });

  it("matches the WCAG reference values", () => {
    expect(relativeLuminance([255, 255, 255])).toBeCloseTo(1, 5);
    expect(contrastRatio(parseHex("#000000"), parseHex("#ffffff"))).toBeCloseTo(21, 5);
    expect(contrastRatio(parseHex("#767676"), parseHex("#ffffff"))).toBeCloseTo(4.54, 2);
  });

  it("composites source-over", () => {
    expect(composite([0, 0, 0], [255, 255, 255], 0.5)).toEqual([128, 128, 128]);
    expect(composite([10, 20, 30], [200, 200, 200], 0)).toEqual([200, 200, 200]);
  });
});

describe("LaneChip tint is one value", () => {
  it("every lane class uses the exported tint percent", () => {
    expect(TINT_PERCENT).toBeGreaterThan(0);
    expect(TINT_CLASSES.map((m) => m[1]).sort()).toEqual([...LANES].sort());
    for (const m of TINT_CLASSES) expect(Number(m[2])).toBe(TINT_PERCENT);
  });
});

describe("LaneChip label contrast against the composited chip", () => {
  for (const [selector, theme] of [
    [":root", "root"],
    [".dark", "dark"],
  ] as const) {
    const src = block(selector);
    for (const lane of LANES) {
      it(`${theme} ${lane} clears ${AA_TEXT}:1 on every row surface`, () => {
        const ink = parseHex(token(src, `tier-${lane}-chip-ink`));
        const tint = parseHex(token(src, `tier-${lane}-ink`));
        const worst = Math.min(
          ...SURFACES[theme].map((s) =>
            contrastRatio(ink, composite(tint, parseHex(token(src, s)), TINT_ALPHA)),
          ),
        );
        expect(worst).toBeGreaterThanOrEqual(AA_TEXT);
      });
    }
  }
});

// Design System v3 (platform-design-system.md §3.1): one lane table on every
// platform, no AUTO token, and rows now light up with translucent overlays —
// hover / pressed and the selected accent wash — composited over the row's
// surface. A chip on a hovered or selected row must still read.
const LANE_TABLE = {
  push: { light: ["#be123c", "#9f1239"], dark: ["#fb7185", "#fda4af"] },
  meeting: { light: ["#4f46e5", "#4338ca"], dark: ["#818cf8", "#c7d2fe"] },
  queue: { light: ["#b45309", "#92400e"], dark: ["#fbbf24", "#fcd34d"] },
  info: { light: ["#0e7490", "#155e75"], dark: ["#22d3ee", "#a5f3fc"] },
  // Dark SILENT chip ink: #bcb6b1, not the spec table's #a8a29e, which fails
  // AA on a selected / pressed row (3.9:1) — see globals.css.
  silent: { light: ["#57534e", "#57534e"], dark: ["#a8a29e", "#bcb6b1"] },
} as const;

describe("v3 lane table", () => {
  for (const lane of LANES) {
    it(`${lane}: dot ink and chip ink match the table in both themes`, () => {
      const [lightDot, lightChip] = LANE_TABLE[lane].light;
      const [darkDot, darkChip] = LANE_TABLE[lane].dark;
      expect(token(block(":root"), `tier-${lane}-ink`)).toBe(lightDot);
      expect(token(block(":root"), `tier-${lane}-chip-ink`)).toBe(lightChip);
      expect(token(block(".dark"), `tier-${lane}-ink`)).toBe(darkDot);
      expect(token(block(".dark"), `tier-${lane}-chip-ink`)).toBe(darkChip);
      // The static tint/border hue is the dark dot value.
      expect(CSS).toMatch(new RegExp(`--color-tier-${lane}: ${darkDot};`));
    });
  }

  it("has no AUTO token at all", () => {
    expect(CSS).not.toMatch(/--(?:color-)?tier-auto/);
  });
});

/** An `rgba(r, g, b, a)` token: the colour and its alpha. */
function rgbaToken(src: string, name: string): { rgb: [number, number, number]; alpha: number } {
  const m = new RegExp(
    `--${name}:\\s*rgba\\((\\d+),\\s*(\\d+),\\s*(\\d+),\\s*([\\d.]+)\\)\\s*;`,
  ).exec(src);
  if (!m) throw new Error(`--${name} missing or not rgba()`);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) };
}

describe("LaneChip label contrast on hovered and selected rows (v3 overlays)", () => {
  for (const [selector, theme] of [
    [":root", "root"],
    [".dark", "dark"],
  ] as const) {
    const src = block(selector);
    for (const lane of LANES) {
      it(`${theme} ${lane} clears ${AA_TEXT}:1 under hover, pressed and selected`, () => {
        const ink = parseHex(token(src, `tier-${lane}-chip-ink`));
        const tint = parseHex(token(src, `tier-${lane}-ink`));
        const ratios = SURFACES[theme].flatMap((s) => {
          const surface = parseHex(token(src, s));
          return ["hover", "pressed", "selected"].map((overlay) => {
            const { rgb, alpha } = rgbaToken(src, overlay);
            const row = composite(rgb, surface, alpha);
            return contrastRatio(ink, composite(tint, row, TINT_ALPHA));
          });
        });
        expect(Math.min(...ratios)).toBeGreaterThanOrEqual(AA_TEXT);
      });
    }
  }
});
