/**
 * Stage 2c: the month view (tap the month title) and every meeting left
 * today, under Today's next-event card.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function phone(page: Page, path: string, width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, path, { insets: "47,0,34,0" });
  await settle(page);
}

test("tapping the month title opens the month grid; a day picks the agenda", async ({ page }) => {
  await phone(page, "/calendar");
  const title = page.getByRole("button", { name: /월 전체 보기/ });
  await expect(title).toHaveAttribute("aria-expanded", "false");
  await title.click();
  await expect(title).toHaveAttribute("aria-expanded", "true");
  const grid = page.getByRole("table", { name: "월 달력" });
  await expect(grid.getByRole("columnheader")).toHaveCount(7);
  await expect(grid.getByRole("button")).toHaveCount(42);
  // Today stays selected and marked.
  const today = grid.locator('button[aria-current="date"]');
  await expect(today).toHaveAttribute("aria-pressed", "true");

  const label = (await today.getAttribute("aria-label")) ?? "";
  const day = Number(/(\d+)일/.exec(label)?.[1] ?? "1");
  const other = day === 28 ? 27 : 28;
  await grid
    .getByRole("button", { name: new RegExp(`월 ${other}일`) })
    .first()
    .click();
  await expect(
    grid.getByRole("button", { name: new RegExp(`월 ${other}일`) }).first(),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { level: 2 })).toContainText(`${other}일`);

  // Back to the week strip.
  await title.click();
  await expect(grid).toHaveCount(0);
  await expect(page.getByRole("list", { name: "이번 주" })).toBeVisible();
});

test("the month grid moves a month at a time and Today comes back", async ({ page }) => {
  await phone(page, "/calendar");
  await page.getByRole("button", { name: /월 전체 보기/ }).click();
  const before = await page.locator(".cal-head__month").innerText();
  await page.getByRole("button", { name: "다음 달" }).dispatchEvent("click");
  await expect(page.locator(".cal-head__month")).not.toHaveText(before);
  await page.getByRole("button", { name: "오늘", exact: true }).click();
  await expect(page.locator(".cal-head__month")).toHaveText(before);
});

test("320pt: the month grid fits, every day at least 44pt tall", async ({ page }) => {
  await phone(page, "/calendar", 320);
  await page.getByRole("button", { name: /월 전체 보기/ }).click();
  const grid = page.getByRole("table", { name: "월 달력" });
  const boxes = await grid
    .getByRole("button")
    .evaluateAll((els) =>
      els.map((e) => e.getBoundingClientRect()).map((r) => ({ h: r.height, right: r.right })),
    );
  expect(Math.min(...boxes.map((b) => b.h))).toBeGreaterThanOrEqual(44);
  expect(Math.max(...boxes.map((b) => b.right))).toBeLessThanOrEqual(320);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test("Today lists every meeting left today, each opening its event", async ({ page }) => {
  await phone(page, "/today");
  const toggle = page.getByRole("button", { name: /^오늘 회의 \d+개 모두 보기$/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const count = Number(/(\d+)개/.exec((await toggle.textContent()) ?? "")?.[1]);
  expect(count).toBeGreaterThanOrEqual(2);
  await toggle.click();
  const list = page.getByRole("list", { name: "오늘 남은 회의" });
  await expect(list.getByRole("listitem")).toHaveCount(count);
  await list.getByRole("button").first().click();
  await expect(page).toHaveURL(/\/calendar\/[^/]+$/);
});
