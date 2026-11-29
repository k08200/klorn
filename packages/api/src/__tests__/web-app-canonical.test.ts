/**
 * Crawlable surface of the app host (app.klorn.ai).
 *
 * klorn.ai decorates every link into the app with first-touch attribution
 * params (`?lp=` / `?utm_*` / `?ref=`, web/src/lib/attribution.ts). Google
 * crawls each decorated link as its own URL, so by 2026-11-29 Search Console
 * held 237 app URLs under "Duplicate without user-selected canonical"
 * (`/privacy?lp=/de/`, `/login?mode=register&lp=/download/`, `/terms?lp=/`, …)
 * against 139 indexed pages, and the sign-in form itself ranked at average
 * position 5.3 for 86 impressions and no clicks.
 *
 * The fix is metadata only: an absolute self-canonical on each page that is
 * meant to be found, and noindex on the one that is not. Attribution is
 * untouched — the params are read client-side; the canonical only tells a
 * crawler which URL is the page.
 *
 * Source-text assertions, because the web package has no unit-test runner
 * (see web-auth-surfaces.test.ts) and these page modules pull next/link and
 * the `@/` alias, which this suite does not resolve.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(__dirname, "../../../web/src/app");
const read = (rel: string) => readFileSync(join(APP, rel), "utf8");

/** Pages a search engine should be able to index, and the one URL each is. */
const PUBLIC_PAGES: ReadonlyArray<readonly [file: string, canonical: string]> = [
  ["privacy/page.tsx", "/privacy"],
  ["terms/page.tsx", "/terms"],
  ["refund/page.tsx", "/refund"],
  ["playground/layout.tsx", "/playground"],
];

/** Every canonical a file declares, read without depending on its formatting. */
function canonicalsIn(file: string): string[] {
  return [...read(file).matchAll(/canonical:\s*"([^"]*)"/g)].map((m) => m[1]);
}

describe("app host canonical URLs", () => {
  // Matched by pattern rather than by an exact source line: reflowing the
  // object or dropping a trailing comma is not a regression, and failing on it
  // would train people to edit the test instead of reading it.
  it.each(PUBLIC_PAGES)("%s declares the canonical %s", (file, canonical) => {
    expect(canonicalsIn(file)).toContain(canonical);
  });

  it("every canonical is an absolute path, never relative", () => {
    // This is the invariant the pairs above cannot express on their own: a
    // second, relative canonical added to the same file would still leave the
    // expected one present. A relative value ("./" or ".") resolves through
    // Next's metadataBase join, whose result depends on the framework version
    // rather than on anything stated here.
    for (const [file] of PUBLIC_PAGES) {
      const found = canonicalsIn(file);
      expect(found.length).toBeGreaterThan(0);
      for (const value of found) expect(value.startsWith("/")).toBe(true);
    }
  });

  it("metadataBase is still the app host, so those paths resolve under it", () => {
    // The canonicals above are paths; they mean app.klorn.ai only while this does.
    expect(read("layout.tsx")).toContain('metadataBase: new URL("https://app.klorn.ai")');
  });
});

describe("app host noindex", () => {
  it("the sign-in page is noindex and still followed", () => {
    const source = read("login/layout.tsx");
    expect(source).toContain("robots: { index: false, follow: true },");
  });

  it("the sign-in metadata lives in the layout, because the page is a client component", () => {
    // Moving it into page.tsx would silently drop it: Next ignores a metadata
    // export from a "use client" module.
    expect(read("login/page.tsx")).toContain('"use client"');
    expect(read("login/page.tsx")).not.toContain("export const metadata");
  });

  it("the sign-in layout is a server component, or its metadata would be ignored", () => {
    // The failure this guards is silent in exactly the same way: adding
    // "use client" to the layout keeps the file compiling and the route
    // rendering, and Next drops the noindex without a word. Checked on the
    // first non-comment line, where the directive has to be to take effect.
    const first = read("login/layout.tsx")
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("//") && !l.startsWith("/*") && !l.startsWith("*"));
    expect(first).not.toMatch(/^["']use client["']/);
  });
});
