/**
 * Rows that a clipped card can hide: the card is a flex item in a scrolling
 * column, so without `flex: none` it shrinks and its last rows can be neither
 * seen nor scrolled to.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

/** Bottom of the last row and the bottom of the card that clips it. */
async function bottoms(page: Page, card: string, row: string) {
  return page.evaluate(
    ([c, r]) => {
      const box = document.querySelector(c as string)?.getBoundingClientRect();
      const last = [...document.querySelectorAll(r as string)].pop()?.getBoundingClientRect();
      return { card: box?.bottom ?? 0, row: last?.bottom ?? Number.POSITIVE_INFINITY };
    },
    [card, row],
  );
}

for (const size of [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 1024, height: 768 },
]) {
  test(`Files: the last file scrolls into view and opens · ${size.width}×${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openApp(page, "/files");
    await settle(page);
    const { card, row } = await bottoms(page, ".file-list", ".file-row");
    expect(row).toBeLessThanOrEqual(card + 1);
    const last = page.locator(".file-row__name").last();
    await last.scrollIntoViewIfNeeded();
    await last.click();
    await expect(page).toHaveURL(/\/files\/.+/);
  });
}

test("phone on its side: every team slot shows and the last can be picked", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openApp(page, "/calendar");
  await settle(page);
  await page.getByRole("button", { name: "팀 빈 시간" }).click();
  await expect(page.getByRole("radio", { name: /10월 21일/ })).toBeVisible();
  const { card, row } = await bottoms(page, ".slots", ".slots__row");
  expect(row).toBeLessThanOrEqual(card + 1);
  const last = page.locator(".slots__row input").last();
  await last.check();
  await expect(last).toBeChecked();
});

test("360: the new event's fill button stays on one line", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await openApp(page, "/calendar");
  await settle(page);
  await page.getByRole("button", { name: "새 일정" }).click();
  const lines = await page.getByRole("button", { name: "채우기" }).evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
  });
  expect(lines).toBe(1);
});
