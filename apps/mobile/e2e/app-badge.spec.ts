/**
 * Stage 3: the app-icon number = the sum of the tab badges (nav-items.ts
 * tabCounts): needs-you under shell v3 (the mock's default), else PUSH mail +
 * approvals waiting. A browser has no icon; the module keeps the last value on
 * window.__klornAppBadge.
 */
import { expect, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

const iconBadge = (page: import("@playwright/test").Page) =>
  page.evaluate(() => (window as unknown as { __klornAppBadge?: number }).__klornAppBadge);

test("the icon number is the sum of the tab badges", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/today", { insets: "47,0,34,0" });
  await settle(page);
  const tabs = await page.locator(".tab-badge").allInnerTexts();
  const sum = tabs.map((t) => Number.parseInt(t, 10)).reduce((a, b) => a + b, 0);
  expect(tabs.length).toBeGreaterThan(0);
  await expect.poll(() => iconBadge(page)).toBe(sum);
});
