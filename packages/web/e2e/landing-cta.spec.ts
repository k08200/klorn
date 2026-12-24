import { expect, type Page, test } from "@playwright/test";

/**
 * How visitors get in. The landing's own buttons live on https://klorn.ai
 * since #719; its links, old DMs and the Slack invite still point at
 * /early-access, which hands visitors to sign-up since it opened (#1202).
 */

async function mockAuthProbes(page: Page) {
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/signup-status", (route) => route.fulfill({ json: { open: true } }));
  await page.route("**/api/auth/providers", (route) =>
    route.fulfill({ json: { providers: [{ id: "google" }] } }),
  );
}

test.describe("Entry paths", () => {
  test.beforeEach(({ page }) => mockAuthProbes(page));

  test("the root raises no JavaScript errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.goto("/");
    await expect(page.locator('input[type="email"]')).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(errors).toEqual([]);
  });

  test("/early-access opens the sign-up form", async ({ page }) => {
    await page.goto("/early-access");
    await expect(page).toHaveURL(/\/login\?mode=register$/);
    await expect(page.getByRole("heading", { name: "Create your Klorn account" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create account" })).toBeVisible();
  });

  test("/early-access keeps a same-origin return path and drops any other", async ({ page }) => {
    await page.goto("/early-access?next=/calendar");
    await expect(page).toHaveURL(/\/login\?mode=register&next=%2Fcalendar$/);
    await page.goto(`/early-access?next=${encodeURIComponent("https://evil.example/")}`);
    await expect(page).toHaveURL(/\/login\?mode=register$/);
  });

  test("the sign-in page has no broken images", async ({ page }) => {
    const backdrop = page.waitForResponse((response) =>
      response.url().endsWith("/brand/optical.webp"),
    );
    await page.goto("/");
    await expect(page.locator('input[type="email"]')).toBeVisible();
    expect((await backdrop).ok()).toBe(true);
    const images = page.locator("img");
    for (const img of await images.all()) {
      await expect
        .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth), {
          message: `image failed to load: ${await img.getAttribute("src")}`,
        })
        .toBeGreaterThan(0);
    }
  });

  test("the sign-in page fits a phone", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    await expect(page.locator('input[type="email"]')).toBeVisible();
    await expect(page.locator("h1").first()).toBeVisible();
    const bodyWidth = await page.evaluate(() => document.body.scrollWidth);
    const viewportWidth = await page.evaluate(() => window.innerWidth);
    expect(bodyWidth).toBeLessThanOrEqual(viewportWidth + 2);
  });
});
