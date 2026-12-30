/** Calendar's Day and Week time grids (VITE_CALENDAR_GRID). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

/** Adds events to the mock's calendar and has the open screen read them. */
async function addEvents(page: Page, events: Array<{ title: string; from: string; to: string }>) {
  await page.evaluate((list) => {
    const mock = (window as unknown as { __klornHubMock: { created: unknown[] } }).__klornHubMock;
    for (const e of list) {
      mock.created.push({
        id: `evt-new-${e.title}`,
        title: e.title,
        startTime: e.from.includes("T") ? `${e.from}:00+09:00` : `${e.from}T00:00:00Z`,
        endTime: e.to.includes("T") ? `${e.to}:00+09:00` : `${e.to}T00:00:00Z`,
        location: null,
        allDay: !e.from.includes("T"),
        provider: "GOOGLE",
        sourceAccountId: null,
      });
    }
  }, events);
  // The screen reads its days again every five minutes.
  await page.clock.fastForward("06:00");
}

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
  const face = (name: RegExp) => page.getByRole("link", { name }).locator(".tgrid__face");
  const investor = face(/^투자사 미팅 .*14:00–15:00.*겹쳐요$/);
  const oneOnOne = face(/^하은 님 1:1, 14:30–15:00/);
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

test("an event past midnight is on both days: dot, list and grid", async ({ page }) => {
  await phone(page);
  await addEvents(page, [{ title: "야간 점검", from: "2026-10-16T23:00", to: "2026-10-18T01:00" }]);
  const day = (n: number) => page.getByRole("button", { name: new RegExp(`^10월 ${n}일`) });
  await expect(day(18)).toHaveAccessibleName(/일정 있음/);
  await day(17).click();
  const row = page.locator(".agenda__row", { hasText: "야간 점검" });
  await expect(row.locator(".agenda__time")).toHaveText("종일");
  await day(18).click();
  await expect(row.locator(".agenda__time")).toHaveText("1:00까지");
  await mode(page, "하루").click();
  await expect(page.getByRole("link", { name: /^야간 점검/ })).toBeAttached();
});

test("a half-hour event answers a fingertip, and never where another one is", async ({ page }) => {
  await phone(page);
  await mode(page, "하루").click();
  const standup = page.getByRole("link", { name: /^팀 스탠드업/ });
  const box = await standup.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  // The room it takes is free time, not a neighbour.
  const boxes = await page
    .locator(".tgrid__block")
    .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) {
      const apart =
        a.bottom <= b.top + 0.5 ||
        b.bottom <= a.top + 0.5 ||
        a.right <= b.left + 0.5 ||
        b.right <= a.left + 0.5;
      expect(apart).toBe(true);
    }
  }
});

test("on the week a miss opens the day, and more all-day events are a full target", async ({
  page,
}) => {
  await phone(page, 320, 640);
  await mode(page, "주간").click();
  await addEvents(
    page,
    ["가", "나", "다"].map((title) => ({ title, from: "2026-10-16", to: "2026-10-17" })),
  );
  const more = page.locator(".tgrid__more");
  await expect(more).toHaveText("+2");
  expect((await more.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.locator(".tgrid__open").nth(2).click();
  await expect(mode(page, "하루")).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".week__day").nth(2)).toHaveAttribute("aria-pressed", "true");
});
