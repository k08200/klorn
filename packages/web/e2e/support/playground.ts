import { expect, type Page } from "@playwright/test";

/**
 * Opens the playground and waits until the page is in the document once.
 *
 * On a busy machine React draws the page before the browser has moved the
 * streamed server copy into place. That copy then waits for a frame in a hidden
 * element (`S:0`), where nobody can see or reach it, but a plain locator finds
 * two of everything.
 */
export async function openPlayground(page: Page, query = "") {
  await page.goto(`/playground${query}`);
  await expect(page.locator('[hidden][id^="S:"]')).toHaveCount(0);
}
