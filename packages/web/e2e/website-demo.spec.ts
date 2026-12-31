import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

/**
 * klorn.ai itself (website/), read from disk: the demo at the top of the page
 * is the size of the window, so every step of it must be in sight. It used to
 * run out below the lower edge of an ordinary laptop window.
 */

const WEBSITE = join(process.cwd(), "../../website");
const ORIGIN = "https://klorn.ai";
const CLOCK_SECONDS = 22;
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

async function openWebsite(page: Page, path: string) {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    let file = join(WEBSITE, decodeURIComponent(url.pathname));
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ contentType: TYPES[extname(file)], body: readFileSync(file) });
  });
  // With reduced motion the scroll position is the clock, so a step stays put.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${ORIGIN}${path}`);
  await page.evaluate(() => document.fonts.ready);
}

async function goToSecond(page: Page, second: number) {
  await page.evaluate((share) => {
    const range = document.documentElement.scrollHeight - innerHeight;
    scrollTo({ top: range * share, behavior: "instant" });
  }, second / CLOCK_SECONDS);
}

/** How far the demo, and the mail in it, run past what can be seen. */
function cutOff(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) =>
      (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
    return {
      window: Math.max(0, Math.round(box(".ph-frame").bottom - innerHeight)),
      mail: Math.max(0, Math.round(box(".ph-roll").bottom - box(".ph-sheet-in").bottom)),
    };
  });
}

const WINDOWS = [
  { width: 1655, height: 875 },
  { width: 1920, height: 945 },
  { width: 1366, height: 650 },
  { width: 1280, height: 600 },
  { width: 1024, height: 768 },
  { width: 820, height: 1180 },
];

for (const path of ["/", "/ko/", "/zh/"]) {
  test(`the demo on ${path} is never cut off at the lower edge`, async ({ page }) => {
    for (const size of WINDOWS) {
      await page.setViewportSize(size);
      await openWebsite(page, path);
      // The first line, the question, the written reply, the next person.
      for (const second of [0.2, 6, 11, 16]) {
        await goToSecond(page, second);
        await expect
          .poll(() => cutOff(page), { message: `${size.width}x${size.height} at ${second} s` })
          .toEqual({ window: 0, mail: 0 });
      }
    }
  });
}

test("on a small phone the written reply comes up until Send is in sight", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openWebsite(page, "/");
  await goToSecond(page, 12);
  await expect(page.locator(".ph-primary")).toBeInViewport({ ratio: 1 });
});
