// The colours of the four states and the second ink (packages/web/src/app/liquid.css)
// hold their words on thick glass, over pure black and pure white, and on every paper tint.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { composite, contrastRatio, parseHex, type Rgb } from "../../../web/src/lib/contrast";

const CSS = readFileSync(resolve(__dirname, "../../../web/src/app/liquid.css"), "utf8");

function block(selector: string, from = 0): string {
  const start = CSS.indexOf(`\n${selector} {`, from);
  if (start < 0) throw new Error(`no ${selector}`);
  return CSS.slice(start, CSS.indexOf("\n}", start));
}
function value(src: string, name: string): string {
  const found = new RegExp(`--${name}:\\s*([^;]+);`).exec(src)?.[1];
  if (!found) throw new Error(`--${name} missing`);
  return found.replace(/\s+/g, " ").trim();
}
/** The two ends of a white-to-tint fill. */
function stops(fill: string): { color: Rgb; alpha: number }[] {
  return [...fill.matchAll(/rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/g)].map((m) => ({
    color: [Number(m[1]), Number(m[2]), Number(m[3])],
    alpha: Number(m[4]),
  }));
}
const GROUNDS = ["#000000", "#ffffff"].map(parseHex);
function worst(ink: string, fill: string): number {
  const over = stops(fill).flatMap(({ color, alpha }) =>
    GROUNDS.map((ground) => composite(color, ground, alpha)),
  );
  expect(over).toHaveLength(4);
  return Math.min(...over.map((ground) => contrastRatio(parseHex(ink), ground)));
}

const STATES = ["mine", "waiting", "see", "done", "late"];
const THEMES = [
  {
    name: "light",
    glass: block("[data-liquid]"),
    states: block(":root"),
    paper: ["#ffffff", "#f3f7ff", "#eef3fd", "#e6eeff"],
  },
  {
    name: "dark",
    glass: block(".dark[data-liquid]"),
    states: block(".dark"),
    paper: ["#141416", "#1a1c22", "#22252d", "#1e2f5e"],
  },
];

describe.each(THEMES)("$name glass", ({ glass, states, paper }) => {
  it("keeps the second ink and the state words at 4.5:1 on thick glass", () => {
    for (const ink of ["lg-ink-2", ...STATES.map((state) => `state-${state}`)]) {
      expect(worst(value(states, ink), value(glass, "lg-thick")), ink).toBeGreaterThan(4.5);
    }
  });

  it("keeps the state words at 4.5:1 on every paper tint", () => {
    for (const state of STATES) {
      for (const ground of paper) {
        const ratio = contrastRatio(parseHex(value(states, `state-${state}`)), parseHex(ground));
        expect(ratio, `${state} on ${ground}`).toBeGreaterThan(4.5);
      }
    }
  });
});
