// The glass fills and the colours of the four states (packages/web/src/app/liquid.css)
// hold their words over whatever lies behind: checked against pure black and pure white,
// and against every paper tint. The two solid sets, for the system's wish and for the
// choice in Settings, stay one set.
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

const STATES = ["mine", "waiting", "see", "done"];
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
  it("keeps both inks at 4.5:1 on bars and on thick glass", () => {
    for (const fill of ["lg-clear", "lg-thick"]) {
      for (const ink of ["lg-clear-ink", "lg-ink-2"]) {
        expect(worst(value(glass, ink), value(glass, fill)), `${ink} on ${fill}`).toBeGreaterThan(
          4.5,
        );
      }
    }
  });

  it("keeps the state signs at 3:1 on bars and their words at 4.5:1 on thick glass", () => {
    for (const state of [...STATES, "late"]) {
      const ink = value(states, `state-${state}`);
      expect(worst(ink, value(glass, "lg-clear")), `${state} sign`).toBeGreaterThan(3);
      expect(worst(ink, value(glass, "lg-thick")), `${state} word`).toBeGreaterThan(4.5);
    }
  });

  it("keeps the state words at 4.5:1 on every paper tint", () => {
    for (const state of [...STATES, "late"]) {
      for (const ground of paper) {
        const ratio = contrastRatio(parseHex(value(states, `state-${state}`)), parseHex(ground));
        expect(ratio, `${state} on ${ground}`).toBeGreaterThan(4.5);
      }
    }
  });
});

describe("less glass", () => {
  it("is the same set for the system's wish and for the choice in Settings", () => {
    const wish = CSS.slice(CSS.indexOf("@media (prefers-reduced-transparency"));
    const names = (src: string) => [...src.matchAll(/--lg-[a-z0-9-]+:\s*[^;]+;/g)].map(String);
    const [asked, chosen] = [
      wish.slice(0, wish.indexOf("\n}")),
      wish.slice(wish.indexOf("\n}"), wish.indexOf("@media (forced-colors")),
    ].map(names);
    expect(asked.length).toBeGreaterThan(20);
    expect([...chosen].sort()).toEqual([...asked].sort());
  });
});
