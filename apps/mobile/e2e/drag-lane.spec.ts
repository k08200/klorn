/**
 * Stage 4: drag a mail onto a lane with a trackpad or mouse (iPad, Fold, DeX).
 * A drag that starts up or down lifts the row (sideways stays the swipe); the
 * move is the lane sheet's, Undo included.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";
import { mockState } from "./mail-helpers";

const row = (page: Page, name: RegExp) => page.getByRole("link", { name }).first();

async function tablet(page: Page) {
  await page.setViewportSize({ width: 1366, height: 1024 });
  await openApp(page, "/mail");
  await settle(page);
}

/** Press on `from`, move straight down first (a lift, not a swipe), then to `to`. */
async function dragTo(page: Page, from: Locator, to: Locator, { drop = true } = {}) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error("not on screen");
  const x = a.x + a.width / 2;
  const y = a.y + a.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 24, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  if (drop) await page.mouse.up();
}

test("a mail dropped on a sidebar lane moves there, and Undo puts it back", async ({ page }) => {
  await tablet(page);
  // The sidebar lists PUSH · MEETING · QUEUE · INFO; SILENT is never a row (sidebar v2).
  await expect(page.locator(".sidebar__lane", { hasText: "SILENT" })).toHaveCount(0);
  const lane = page.locator(".sidebar__lane", { hasText: "QUEUE" });
  await dragTo(page, row(page, /한끼배달/), lane, { drop: false });
  await expect(lane).toHaveAttribute("data-drop-over", "true");
  await expect(page.locator(".mail-drag-ghost")).toContainText("QUEUE");
  await page.mouse.up();
  await expect(page.locator(".mail-drag-ghost")).toHaveCount(0);
  await expect
    .poll(async () => (await mockState(page)).tiers)
    .toEqual([["email-att-info-1", "QUEUE"]]);
  expect((await mockState(page)).pins).toEqual([]);
  // Letting go did not open the mail.
  await expect(page).toHaveURL(/\/mail(\?|$)/);
  await page.getByRole("button", { name: "실행 취소" }).click();
  await expect(row(page, /한끼배달/)).toBeVisible();
  await expect
    .poll(async () => (await mockState(page)).tiers)
    .toEqual([["email-att-info-1", "INFO"]]);
});

test("a mail dropped on a lane tab moves there", async ({ page }) => {
  await tablet(page);
  await dragTo(page, row(page, /한끼배달/), page.getByRole("tab", { name: /^QUEUE/ }));
  await expect
    .poll(async () => (await mockState(page)).tiers)
    .toEqual([["email-att-info-1", "QUEUE"]]);
});

test("Escape, or letting go off a lane, moves nothing", async ({ page }) => {
  await tablet(page);
  await dragTo(page, row(page, /한끼배달/), page.locator(".sidebar__lane", { hasText: "QUEUE" }), {
    drop: false,
  });
  await page.keyboard.press("Escape");
  await expect(page.locator(".mail-drag-ghost")).toHaveCount(0);
  await page.mouse.up();
  await dragTo(page, row(page, /한끼배달/), page.getByRole("tab", { name: /^전체/ }));
  await expect(row(page, /한끼배달/)).toBeVisible();
  expect((await mockState(page)).tiers).toEqual([]);
});

test("a sideways drag is still the swipe", async ({ page }) => {
  await tablet(page);
  const target = row(page, /한끼배달/);
  const box = await target.boundingBox();
  if (!box) throw new Error("not on screen");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 160, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByRole("dialog", { name: "레인 옮기기" })).toBeVisible();
  await expect(page.locator(".mail-drag-ghost")).toHaveCount(0);
});
