/** Calendar's Day and Week time grids (VITE_CALENDAR_GRID). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function phone(page: Page, width = 390, height = 844) {
  await page.setViewportSize({ width, height });
  await openApp(page, "/calendar", { insets: width < 600 ? "47,0,34,0" : undefined });
  await settle(page);
}

const mode = (page: Page, name: string) =>
  page.getByRole("radiogroup", { name: "캘린더 보기" }).getByRole("radio", { name });

test("Day draws the day's events by the hour and shares an overlap", async ({ page }) => {
  await phone(page);
  await expect(mode(page, "목록")).toHaveAttribute("aria-checked", "true");
  await mode(page, "하루").click();
  const investor = page.getByRole("link", { name: /^투자사 미팅 .*14:00–15:00.*겹쳐요$/ });
  const oneOnOne = page.getByRole("link", { name: /^하은 님 1:1, 14:30–15:00/ });
  const [a, b] = [await investor.boundingBox(), await oneOnOne.boundingBox()];
  if (!a || !b) throw new Error("no blocks");
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + 0.5);
  expect(b.y - a.y).toBeCloseTo((a.height + 2) / 2, 0);
  await expect(page.locator(".tgrid__now")).toHaveCount(1);
});

test("an event opens from the grid and Back returns to the same place", async ({ page }) => {
  await phone(page);
  await mode(page, "하루").click();
  const pane = page.locator(".cal-scroll");
  await pane.evaluate((el) => {
    el.scrollTop = 700;
  });
  await page.getByRole("link", { name: /^투자사 미팅/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("투자사 미팅");
  await page.getByRole("button", { name: "캘린더", exact: true }).first().click();
  await expect(mode(page, "하루")).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => pane.evaluate((el) => Math.round(el.scrollTop))).toBe(700);
});

for (const [name, width, height] of [
  ["small phone", 320, 640],
  ["phone", 390, 844],
  ["tablet", 1180, 820],
] as const) {
  test(`Week lines its columns up with the strip's days: ${name}`, async ({ page }) => {
    await phone(page, width, height);
    await mode(page, "주간").click();
    const cols = page.locator(".tgrid__col");
    await expect(cols).toHaveCount(7);
    for (const i of [0, 3, 6]) {
      const day = await page.locator(".week__day").nth(i).boundingBox();
      const col = await cols.nth(i).boundingBox();
      if (!day || !col) throw new Error("no column");
      expect(Math.abs(day.x + day.width / 2 - (col.x + col.width / 2))).toBeLessThan(1.5);
    }
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(wide).toBe(false);
  });
}

test("a day of the week opens as Day; the picked view comes back next time", async ({ page }) => {
  await phone(page);
  await mode(page, "주간").click();
  await page.locator(".week__day").nth(2).click();
  await expect(mode(page, "하루")).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".week__day").nth(2)).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await settle(page);
  await expect(mode(page, "주간")).toHaveAttribute("aria-checked", "true");
});

test("the month above Week shows the picked day, and Week closes the month", async ({ page }) => {
  await phone(page);
  await mode(page, "주간").click();
  await page.getByRole("button", { name: /월 전체 보기/ }).click();
  await expect(page.locator(".tgrid__col")).toHaveCount(1);
  await mode(page, "주간").click();
  await expect(page.getByRole("table", { name: "월 달력" })).toHaveCount(0);
  await expect(page.locator(".tgrid__col")).toHaveCount(7);
});

test("the arrow keys move the switch", async ({ page }) => {
  await phone(page);
  await mode(page, "목록").focus();
  await page.keyboard.press("ArrowRight");
  await expect(mode(page, "하루")).toBeFocused();
  await expect(mode(page, "하루")).toHaveAttribute("aria-checked", "true");
});
