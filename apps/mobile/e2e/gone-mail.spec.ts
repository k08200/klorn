/**
 * The server answers a deleted mail with 200 `{ error }`. Opening one from an
 * old notification must show a problem on a live app, never a blank page.
 */
import { expect, test } from "@playwright/test";
import { settle } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

test("a mail that is gone shows a problem and the app stays usable", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("/mail/no-such-mail");
  await expect(page.getByRole("alert").first()).toBeVisible();
  await page.goto("/mail");
  await settle(page);
  await expect(page.locator("a.mail-row").first()).toBeVisible();
  expect(errors).toEqual([]);
});
