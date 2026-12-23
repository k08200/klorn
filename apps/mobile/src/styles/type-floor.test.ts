/**
 * The type floor (mobile v2 plan, stage 1-3): no text under 13px, except the
 * tab bar's labels and badge at 11px (--type-tab, as iOS tab bars are
 * 10–11pt) — and the reader's bottom bar, which stands in for the tab bar
 * while a mail is open. A stylesheet that slips below it fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");
const FLOOR = 13;

/** Where --type-tab may be used: the tab bar and the reader's bar in its place. */
const TAB_SIZED = new Set([
  "layout/shell.css .tabbar__item",
  "layout/shell.css .tab-badge",
  "screens/mail/reader.css .reader-bar__button",
]);

/** Text that is artwork: aria-hidden glyphs whose words are said beside them. */
const ARTWORK = new Set([
  "screens/files/files.css .file-tile",
  "ui/provider-mark.css .provider-mark",
]);

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

interface Decl {
  where: string;
  value: string;
}

/** Each `font-size` with the first selector of its rule, comments stripped. */
function fontSizes(path: string): Decl[] {
  const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  // POSIX separators on every OS, so the allow-lists match on Windows too.
  const file = relative(SRC, path).split(sep).join("/");
  const out: Decl[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = rule.exec(css); m; m = rule.exec(css)) {
    const selector = (m[1] ?? "").trim().split(",")[0]?.trim() ?? "";
    for (const d of (m[2] ?? "").matchAll(/(?:^|;)\s*font-size\s*:\s*([^;]+)/g)) {
      out.push({ where: `${file} ${selector}`, value: (d[1] ?? "").trim() });
    }
  }
  return out;
}

/** The px a literal size resolves to, or null when it is a token or relative. */
function literalPx(value: string): number | null {
  const px = /^(\d+(?:\.\d+)?)px$/.exec(value);
  if (px) return Number(px[1]);
  const unit = /^calc\(\s*(\d+(?:\.\d+)?)\s*\*\s*var\(--u\)\s*\)$/.exec(value);
  if (unit) return Number(unit[1]);
  return null;
}

const decls = cssFiles(SRC).flatMap(fontSizes);

describe("type floor", () => {
  it("finds the stylesheets", () => {
    expect(decls.length).toBeGreaterThan(50);
  });

  it("has no literal size under 13px outside artwork", () => {
    const under = decls.filter((d) => {
      const px = literalPx(d.value);
      return px !== null && px < FLOOR && !ARTWORK.has(d.where);
    });
    expect(under).toEqual([]);
  });

  it("uses the 11px tab size only on the tab bar", () => {
    const tab = decls.filter((d) => d.value.includes("--type-tab"));
    expect(tab.map((d) => d.where).filter((w) => !TAB_SIZED.has(w))).toEqual([]);
  });

  it("reads every mail body at 1.7, plain text and HTML alike", () => {
    const body = readFileSync(join(SRC, "screens/mail/reader.css"), "utf8");
    const rule = /\.reader__text\s*\{([^}]*)\}/.exec(body)?.[1] ?? "";
    expect(/line-height:\s*([^;]+);/.exec(rule)?.[1]?.trim()).toBe("1.7");
    const frame = readFileSync(join(SRC, "screens/mail/mail-html.ts"), "utf8");
    expect(frame).toMatch(/body\{[^}]*font:16px\/1\.7 /);
  });

  it("keeps every type token at 13px or more, but the tab's", () => {
    const tokens = readFileSync(join(SRC, "styles/tokens.css"), "utf8");
    const small = [
      ...tokens.matchAll(/(--(?:role|type)-[a-z-]+)\s*:\s*calc\((\d+(?:\.\d+)?) \* var\(--u\)\)/g),
    ]
      .filter(([, name, n]) => !name?.endsWith("-lh") && Number(n) < FLOOR)
      .map(([, name]) => name);
    expect(small).toEqual(["--type-tab"]);
  });
});
