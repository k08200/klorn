/**
 * An open window and a new version of Klorn: it refreshes alone only when that
 * loses nothing, and asks with a card otherwise. The new version is a made-up
 * mark; the page itself is the build under test.
 */
import { expect, type Page, test } from "@playwright/test";

const NEXT_BUILD = "feedfacefeedface";
const CARD = /new version of Klorn is ready/i;

// The built page registers the real service worker, which would fetch the
// reloaded page itself, past the made-up one below.
test.use({ serviceWorkers: "block" });

async function open(page: Page, build: string | null) {
  await page.addInitScript(() => {
    const w = window as { __loads?: number };
    w.__loads = Number(sessionStorage.getItem("test.loads") ?? "0") + 1;
    sessionStorage.setItem("test.loads", String(w.__loads));
  });
  if (build) await page.route("**/build-mark.json", (r) => r.fulfill({ json: { build } }));
  await page.clock.install();
  // Signed out, the chat page still mounts the shell the update card lives in.
  await page.goto("/login");
  await page.waitForLoadState("load");
  // A test's clock may run far ahead: past ten seconds without the running app,
  // a page takes its scripts for lost (lib/missing-files.ts).
  await page.waitForFunction(() => window.klornPageGuard !== undefined);
}
const loads = (page: Page) => page.evaluate(() => (window as { __loads?: number }).__loads);

/** The page as if it were a calm screen: the sign-in route never refreshes alone. */
const asCalmRoute = (page: Page) => page.evaluate(() => history.replaceState(null, "", "/today"));

test("an untouched window refreshes by itself, once", async ({ page }) => {
  await open(page, NEXT_BUILD);
  await expect(page.getByText(CARD)).toBeVisible();
  await asCalmRoute(page);
  await page.route("**/today", (r) => r.fulfill({ contentType: "text/html", body: "<p>next</p>" }));
  await page.clock.runFor(60_000);
  await expect(page.getByText(CARD)).toBeVisible();
  await page.clock.runFor(120_000);
  await expect(page.getByText("next")).toBeVisible();
  expect(await loads(page)).toBe(2);
});

test("a window with something typed is never refreshed, the card asks", async ({ page }) => {
  await open(page, NEXT_BUILD);
  await expect(page.getByText(CARD)).toBeVisible();
  await page.locator("input[type=email]").first().fill("mia@example.com");
  await asCalmRoute(page);
  await page.clock.runFor(30 * 60_000);
  await expect(page.getByText(CARD)).toBeVisible();
  expect(await loads(page)).toBe(1);
});

test("the sign-in page is not refreshed alone; the button refreshes it", async ({ page }) => {
  await open(page, NEXT_BUILD);
  await page.clock.runFor(30 * 60_000);
  expect(await loads(page)).toBe(1);
  await page.getByRole("button", { name: "Update" }).click();
  await expect.poll(() => loads(page)).toBe(2);
});

test("words that would be lost are named before the button refreshes", async ({ page }) => {
  await open(page, NEXT_BUILD);
  const field = page.locator("input[type=email]").first();
  await field.fill("mia@example.com");
  const update = page.getByRole("button", { name: "Update" });
  await update.click();
  await expect(page.getByText(/that is not sent/i)).toBeVisible();
  await expect(field).toHaveValue("mia@example.com");
  expect(await loads(page)).toBe(1);
  await update.click();
  await expect.poll(() => loads(page)).toBe(2);
});

test("words typed before the new version came count too", async ({ page }) => {
  await open(page, null);
  await page.locator("input[type=email]").first().fill("mia@example.com");
  await page.route("**/build-mark.json", (r) => r.fulfill({ json: { build: NEXT_BUILD } }));
  // The window comes back to the front and looks again.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(CARD)).toBeVisible();
  await asCalmRoute(page);
  await page.clock.runFor(30 * 60_000);
  expect(await loads(page)).toBe(1);
  await page.getByRole("button", { name: "Update" }).click();
  await expect(page.getByText(/that is not sent/i)).toBeVisible();
  expect(await loads(page)).toBe(1);
});

test("words that are gone again cost no second press", async ({ page }) => {
  await open(page, NEXT_BUILD);
  const field = page.locator("input[type=email]").first();
  await field.fill("mia@example.com");
  await field.fill("");
  await page.getByRole("button", { name: "Update" }).click();
  await expect.poll(() => loads(page)).toBe(2);
});

test("later hides the card", async ({ page }) => {
  await open(page, NEXT_BUILD);
  await page.getByRole("button", { name: "Later" }).click();
  await expect(page.getByText(CARD)).toHaveCount(0);
});

test("the same version asks nothing", async ({ page }) => {
  await open(page, null);
  const mark = await page.evaluate(async () => (await fetch("/build-mark.json")).json());
  expect(mark.build).toMatch(/^[0-9a-f]{16}$/);
  await page.clock.runFor(5 * 60_000);
  await expect(page.getByText(CARD)).toHaveCount(0);
  expect(await loads(page)).toBe(1);
});

test("a new worker waits until the page lets it in", async ({ request }) => {
  const sw = await (await request.get("/sw.js")).text();
  expect(sw).toContain('importScripts("/build-mark.js")');
  const install = sw.slice(
    sw.indexOf('addEventListener("install"'),
    sw.indexOf('addEventListener("message"'),
  );
  expect(install).not.toContain("skipWaiting()");
  expect(await (await request.get("/build-mark.js")).text()).toMatch(
    /KLORN_BUILD = "[0-9a-f]{16}"/,
  );
});
