/** Scrolled content must not show through behind the phone's clock and battery. */
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 393, height: 852 } });

for (const path of ["/today", "/mail", "/calendar", "/files", "/settings"]) {
  test(`${path}: nothing scrolls under the status bar`, async ({ page }) => {
    await page.goto(path);
    // What an iPhone reports for its notch; a desktop browser reports none.
    await page.addStyleTag({ content: ":root{--safe-area-inset-top:59px}" });
    const shell = page.locator('.shell[data-nav="tabs"]');
    await expect(shell).toBeVisible();
    await page.waitForLoadState("networkidle");
    const clip = { x: 0, y: 0, width: 393, height: 58 };
    const before = await page.screenshot({ clip });
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>(".shell__content *")) {
        if (/auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = 130;
      }
    });
    await page.waitForTimeout(300);
    expect((await page.screenshot({ clip })).equals(before)).toBe(true);
  });
}
