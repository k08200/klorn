/** Calendar's year view (VITE_CALENDAR_GRID). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function openYear(page: Page, width = 390, scenario = "default") {
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, "/calendar", { scenario, insets: "47,0,34,0" });
  await settle(page);
  await page.getByRole("button", { name: /연도 전체 보기/ }).click();
}

const months = (page: Page) => page.getByRole("list", { name: "연간 달력" }).getByRole("button");

test("the year shows twelve months, marks busy days and opens a month", async ({ page }) => {
  await openYear(page);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("2026");
  await expect(months(page)).toHaveCount(12);
  const october = page.getByRole("button", { name: /^10월, 일정 있는 날 [1-9]\d*일$/ });
  await expect(october).toHaveAttribute("aria-current", "date");
  // Clear of the tab bar, which lies over the list.
  const [box, bar] = [await october.boundingBox(), await page.locator(".tabbar").boundingBox()];
  if (!box || !bar) throw new Error("no month");
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
  await page.getByRole("button", { name: /^3월/ }).click();
  await expect(page.getByRole("table", { name: "월 달력" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("3월");
  await expect(page.getByRole("heading", { level: 2 })).toContainText("3월 1일");
});

test("this month opens on today; the years beside it, and back to today", async ({ page }) => {
  await openYear(page);
  await page.getByRole("button", { name: "다음 해" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("2027");
  await page.getByRole("button", { name: "오늘", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("2026");
  await page.getByRole("button", { name: /^10월/ }).click();
  await expect(page.locator('.month__day[aria-current="date"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("offline the months stay, without claiming that they are empty", async ({ page }) => {
  await openYear(page, 390, "offline");
  await expect(months(page)).toHaveCount(12);
  await expect(page.getByText(/일정 있는 날/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "10월", exact: true })).toBeVisible();
});

for (const width of [320, 1180]) {
  test(`the year fits ${width}px`, async ({ page }) => {
    await openYear(page, width);
    await expect(months(page)).toHaveCount(12);
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(wide).toBe(0);
    const cut = await page
      .locator(".year__day")
      .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).length);
    expect(cut).toBe(0);
  });
}

const reads = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __klornHubMock: { yearReads: string[] } }).__klornHubMock.yearReads,
  );

test("the year is read once, not on a timer, and again after an event changed", async ({
  page,
}) => {
  await openYear(page);
  const october = page.getByRole("button", { name: /^10월/ });
  await expect(october).toHaveAccessibleName(/일정 있는 날/);
  expect(await reads(page)).toEqual(["2026"]);
  await page.clock.fastForward("30:00");
  await october.click();
  await page.getByRole("button", { name: /연도 전체 보기/ }).click();
  await expect(october).toHaveAccessibleName(/일정 있는 날/);
  expect(await reads(page)).toEqual(["2026"]);
  // Deleting an event is a change.
  await october.click();
  await page.getByRole("button", { name: /^10월 17일/ }).click();
  await page.getByRole("link", { name: "병원 예약" }).click();
  await page.getByRole("button", { name: "삭제", exact: true }).click();
  await page.getByRole("button", { name: "일정 삭제" }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await page.getByRole("button", { name: /연도 전체 보기/ }).click();
  await expect.poll(() => reads(page)).toEqual(["2026", "2026"]);
});

test("the year is read again after a declined invitation", async ({ page }) => {
  await openYear(page);
  await expect.poll(() => reads(page)).toEqual(["2026"]);
  await page.getByRole("button", { name: /^10월/ }).click();
  await page.getByRole("button", { name: /^10월 17일/ }).click();
  await page.getByRole("link", { name: /분기 오프사이트 킥오프/ }).click();
  await page.getByRole("button", { name: "불참", exact: true }).click();
  await page.getByRole("button", { name: "초대 거절하기" }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await page.getByRole("button", { name: /연도 전체 보기/ }).click();
  await expect.poll(() => reads(page)).toEqual(["2026", "2026"]);
});

test("the year is read again after an approval, which can change an event", async ({ page }) => {
  await openYear(page);
  await expect.poll(() => reads(page)).toEqual(["2026"]);
  await page.locator(".tabbar").getByRole("link", { name: /비서/ }).click();
  await page.getByRole("tab", { name: /승인/ }).click();
  await page
    .getByRole("button", { name: /^승인: / })
    .last()
    .click();
  await page.clock.runFor(6_000);
  await expect(page.getByRole("tab", { name: "승인 2" })).toBeVisible();
  await page
    .locator(".tabbar")
    .getByRole("link", { name: /캘린더|일정/ })
    .click();
  await page.getByRole("button", { name: /연도 전체 보기/ }).click();
  await expect.poll(() => reads(page)).toEqual(["2026", "2026"]);
});

test("on a server without the route the year still shows its days", async ({ page }) => {
  await openYear(page, 390, "oldServer");
  await expect(page.getByRole("button", { name: /^10월, 일정 있는 날 [1-9]\d*일$/ })).toBeVisible();
  expect(await reads(page)).toEqual([]);
});
