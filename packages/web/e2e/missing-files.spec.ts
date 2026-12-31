/**
 * A script or style of Klorn that cannot be loaded, as in the first seconds of
 * a release: once the file is there the window loads itself again, once, never
 * while that would lose something, and otherwise a line offers it; a window that
 * outlived a release does not wait for the file, which is gone for good
 * (src/lib/missing-files.ts; a 404 the browser keeps: missing-file-kept.spec.ts). The
 * answers 404 are made up; the page is the build under test.
 */
import { expect, type Page, type Route, test } from "@playwright/test";
import { shot } from "./support/mail-cleanup";

test.use({ serviceWorkers: "block" });

const WAIT_MS = 3_000;
const line = (page: Page) => page.locator("#klorn-missing-files");
const loads = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem("test.loads")));
const email = (page: Page) => page.locator("input[type=email]").first();
const none = (route: Route) =>
  route.fulfill({ status: 404, contentType: "text/html", body: "<p>Not found</p>" });

async function countLoads(page: Page, language = "ko") {
  await page.addInitScript((lang) => {
    localStorage.setItem("klorn-profile", JSON.stringify({ language: lang }));
    sessionStorage.setItem("test.loads", `${Number(sessionStorage.getItem("test.loads")) + 1}`);
  }, language);
}
/** Answers 404 for the files, the first time only or always. */
async function lose(page: Page, files: RegExp, always: boolean) {
  const lost = new Set<string>();
  await page.route(files, (route) => {
    const url = route.request().url();
    if (!always && lost.has(url)) return route.continue();
    lost.add(url);
    return none(route);
  });
}
/** Two looks for the file, three seconds apart, before the line comes. */
const LOOKED_MS = 15_000;
/** A file asked for after the page is up, as a move to another page does. */
const askFor = (page: Page, src: string) =>
  page.evaluate((address) => {
    const script = document.createElement("script");
    script.src = address;
    document.head.append(script);
  }, src);
const GONE = "/_next/static/chunks/0000-gone.js";

for (const [name, files] of [
  ["the app's first script", /\/_next\/static\/chunks\/main-app-[^/]+\.js$/],
  ["the page's own script", /\/_next\/static\/chunks\/app\/login\/page-[^/]+\.js$/],
  ["a style", /\/_next\/static\/css\/[^/]+\.css$/],
] as const) {
  test(`${name} is missing once: one reload, and the page is whole`, async ({ page }) => {
    await countLoads(page);
    await lose(page, files, false);
    await page.goto("/login");
    await expect.poll(() => loads(page).catch(() => 0), { timeout: 15_000 }).toBe(2);
    await page.waitForLoadState("load");
    // It works: what is typed reaches the running app.
    await expect.poll(() => page.evaluate(() => window.klornPageGuard !== undefined)).toBe(true);
    await expect(email(page)).toBeVisible();
    expect(await page.evaluate(() => [...document.styleSheets].length)).toBeGreaterThan(0);
    await page.waitForTimeout(WAIT_MS + 1_000);
    expect(await loads(page)).toBe(2);
    await expect(line(page)).toHaveCount(0);
  });
}

/**
 * As WebKit is: it does not say how a file was answered, and a style's error
 * comes before the page's inline code listens.
 */
const tellsNothing = (page: Page) =>
  page.addInitScript(() => {
    Reflect.deleteProperty(PerformanceResourceTiming.prototype, "responseStatus");
    const early = (event: Event) => {
      if (event.target instanceof HTMLLinkElement) event.stopImmediatePropagation();
    };
    addEventListener("error", early, true);
  });

test("a style that failed before our own code ran, in a browser that does not tell", async ({
  page,
}) => {
  await tellsNothing(page);
  await countLoads(page);
  await lose(page, /\/_next\/static\/css\/[^/]+\.css$/, false);
  await page.goto("/login");
  await expect.poll(() => loads(page).catch(() => 0), { timeout: 15_000 }).toBe(2);
  await expect(email(page)).toBeVisible();
  await page.waitForTimeout(WAIT_MS + 1_000);
  expect(await loads(page)).toBe(2);
  await expect(line(page)).toHaveCount(0);
});

test("a whole page stays as it is in a browser that does not tell", async ({ page }) => {
  await tellsNothing(page);
  await countLoads(page);
  await page.goto("/login");
  await expect(email(page)).toBeVisible();
  // Past the moment such a page is looked at once more.
  await page.waitForTimeout(12_000);
  expect(await loads(page)).toBe(1);
  await expect(line(page)).toHaveCount(0);
});

test("a file that failed before our own code ran is noticed too", async ({ page }) => {
  await countLoads(page);
  await lose(page, /\/_next\/static\/chunks\/main-app-[^/]+\.js$/, false);
  let slow = true;
  // The page's inline code waits for its styles, the scripts do not.
  await page.route(/\/_next\/static\/css\//, async (route) => {
    if (slow) await new Promise((resolve) => setTimeout(resolve, 1_500));
    return route.continue();
  });
  await page.goto("/login");
  slow = false;
  await expect.poll(() => loads(page).catch(() => 0), { timeout: 15_000 }).toBe(2);
  await expect.poll(() => page.evaluate(() => window.klornPageGuard !== undefined)).toBe(true);
});

for (const [language, words, reload] of [
  ["ko", "화면 일부를 불러오지 못했어요.", "다시 불러오기"],
  ["en", "Part of this page did not load.", "Reload"],
  ["zh", "页面有一部分未能加载。", "重新加载"],
] as const) {
  test(`still missing: no reload, only the line (${language})`, async ({ page }) => {
    await countLoads(page, language);
    await lose(page, /\/_next\/static\/chunks\/main-app-[^/]+\.js$/, true);
    await page.goto("/login");
    await expect(line(page)).toBeVisible({ timeout: LOOKED_MS });
    await expect(line(page).getByRole("status")).toHaveText(words);
    await page.waitForTimeout(2 * WAIT_MS);
    expect(await loads(page)).toBe(1);
    await expect(line(page)).toHaveCount(1);
    const button = line(page).getByRole("button", { name: reload });
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await shot(page, `missing-files-${language}-1280`);
    // By keyboard, and only when asked.
    await button.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => loads(page).catch(() => 0)).toBe(2);
    await expect(line(page)).toBeVisible({ timeout: LOOKED_MS });
    await page.waitForTimeout(WAIT_MS + 1_000);
    expect(await loads(page)).toBe(2);
  });
}

test("the line can be reached with Tab and fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await countLoads(page);
  await lose(page, /\/_next\/static\/chunks\/main-app-[^/]+\.js$/, true);
  await page.goto("/login");
  await expect(line(page)).toBeVisible({ timeout: LOOKED_MS });
  await expect(line(page)).toBeInViewport({ ratio: 1 });
  const button = line(page).getByRole("button");
  for (let i = 0; i < 40; i += 1) {
    if (await button.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(button).toBeFocused();
  await shot(page, "missing-files-ko-390");
});

test("the line in the dark theme", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("klorn-theme", "dark"));
  await countLoads(page);
  await lose(page, /\/_next\/static\/chunks\/main-app-[^/]+\.js$/, true);
  await page.goto("/login");
  await expect(line(page)).toBeVisible({ timeout: LOOKED_MS });
  await expect(line(page)).toHaveCSS("background-color", "rgb(28, 28, 31)");
  await shot(page, "missing-files-dark-1280");
});

test("another site's script never reloads the page, nor does a picture of ours", async ({
  page,
}) => {
  await countLoads(page);
  await page.route("https://static.cloudflareinsights.com/**", (route) => route.abort());
  await page.goto("/login");
  await page.waitForLoadState("load");
  await askFor(page, "https://static.cloudflareinsights.com/beacon.min.js");
  await askFor(page, "/somewhere-else.js");
  await page.evaluate(() => {
    const picture = new Image();
    picture.src = "/_next/static/media/gone.png";
    document.body.append(picture);
  });
  await page.waitForTimeout(WAIT_MS + 1_500);
  expect(await loads(page)).toBe(1);
  await expect(line(page)).toHaveCount(0);
});

test("a second missing file on the same build shows the line, no second reload", async ({
  page,
}) => {
  await countLoads(page);
  let missing = true;
  await page.route(`**${GONE}`, (route) => {
    if (missing) return none(route);
    return route.fulfill({ contentType: "text/javascript", body: "" });
  });
  await page.goto("/login");
  await page.waitForLoadState("load");
  await askFor(page, GONE);
  await page.waitForTimeout(500);
  missing = false;
  await expect.poll(() => loads(page).catch(() => 0), { timeout: 10_000 }).toBe(2);
  await page.waitForLoadState("load");
  missing = true;
  await askFor(page, GONE);
  await expect(line(page)).toBeVisible();
  await page.waitForTimeout(WAIT_MS + 1_000);
  expect(await loads(page)).toBe(2);
});

/** The site serves a newer build than this page until the page loads anew. */
async function release(page: Page) {
  let newer = true;
  page.on("request", (request) => {
    if (request.isNavigationRequest()) newer = false;
  });
  await page.route("**/build-mark.json*", (route) =>
    newer ? route.fulfill({ json: { build: "feedfacefeedface" } }) : route.fallback(),
  );
}

test("a window older than the release: its file is gone for good, one reload heals it", async ({
  page,
}) => {
  await countLoads(page);
  await page.route(`**${GONE}`, none);
  await page.goto("/login");
  await page.waitForLoadState("load");
  await release(page);
  const from = Date.now();
  await askFor(page, GONE);
  // One look, not two: the file is not waited for.
  await expect.poll(() => loads(page).catch(() => 0), { timeout: 5_500 }).toBe(2);
  console.log(`note old window: loads again ${Date.now() - from} ms after the file was missed`);
  await expect.poll(() => page.evaluate(() => window.klornPageGuard !== undefined)).toBe(true);
  await expect(email(page)).toBeVisible();
  await page.waitForTimeout(3 * WAIT_MS);
  expect(await loads(page)).toBe(2);
  await expect(line(page)).toHaveCount(0);
});

for (const [name, answer] of [
  ["is missing", none],
  ["never comes", () => {}],
  ["is not a build", (route: Route) => route.fulfill({ json: { build: 7 } })],
] as const) {
  test(`the site's answer about its build ${name}: the line, no reload`, async ({ page }) => {
    await countLoads(page);
    await page.route(`**${GONE}`, none);
    await page.goto("/login");
    await page.waitForLoadState("load");
    await page.route("**/build-mark.json*", answer);
    await askFor(page, GONE);
    await expect(line(page)).toBeVisible({ timeout: LOOKED_MS });
    await page.waitForTimeout(WAIT_MS + 1_000);
    expect(await loads(page)).toBe(1);
    await expect(email(page)).toBeVisible();
  });
}

test("without storage it never reloads by itself", async ({ page }) => {
  let opened = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest()) opened += 1;
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  });
  await page.goto("/login");
  await page.waitForLoadState("load");
  await askFor(page, GONE);
  await expect(line(page)).toBeVisible();
  await page.waitForTimeout(WAIT_MS + 1_000);
  expect(opened).toBe(1);
});

test("without a connection the page stays as it is", async ({ page, context }) => {
  await countLoads(page);
  await page.goto("/login");
  await page.waitForLoadState("load");
  await context.setOffline(true);
  await askFor(page, GONE);
  await expect(line(page)).toBeVisible({ timeout: 10_000 });
  expect(await loads(page)).toBe(1);
  await expect(email(page)).toBeVisible();
});
