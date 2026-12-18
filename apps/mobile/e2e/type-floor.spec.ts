/**
 * Stage 1-3 readability, checked where the user sees it: no text under 13px
 * (the drag ghost slipped to 12px in stage 4) and a plain-text mail body at
 * line-height 1.7, like an HTML mail's frame (Q8). Computed styles, so a
 * token or cascade change that breaks either fails here too.
 */
import { expect, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

test("the drag ghost's lane name is at the 13px floor", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1024 });
  await openApp(page, "/mail");
  await settle(page);
  const from = page.getByRole("link", { name: /한끼배달/ }).first();
  const lane = page.locator(".sidebar__lane", { hasText: "SILENT" });
  const a = await from.boundingBox();
  const b = await lane.boundingBox();
  if (!a || !b) throw new Error("not on screen");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 24, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  const ghost = page.locator(".mail-drag-ghost__lane");
  await expect(ghost).toContainText("SILENT");
  const px = await ghost.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
  expect(px).toBeGreaterThanOrEqual(13);
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

test("a plain-text mail reads at line-height 1.7 on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/mail", { insets: "47,0,34,0" });
  await settle(page);
  await page
    .getByRole("link", { name: /Mark Chen/ })
    .first()
    .click();
  const text = page.locator(".reader__text").first();
  await expect(text).toContainText("Would Friday afternoon work");
  const ratio = await text.evaluate((el) => {
    const s = getComputedStyle(el);
    return Number.parseFloat(s.lineHeight) / Number.parseFloat(s.fontSize);
  });
  expect(ratio).toBeCloseTo(1.7, 2);
});
