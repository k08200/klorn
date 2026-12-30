import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

// Today's "답장할 고객" block (VITE_CUSTOMER_REPLIES, on in mock mode): listed only when a customer is waiting, closed
// by hand where the server allows it, and brought back with the undo.

async function phone(page: Page, scenario?: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/today", { insets: "47,0,34,0", scenario });
  await settle(page);
}

const block = (page: Page) => page.getByRole("region", { name: "답장할 고객" });

test("the block is absent while no customer is waiting", async ({ page }) => {
  await phone(page);
  await expect(page.getByRole("heading", { name: "홈" })).toBeVisible();
  await expect(block(page)).toHaveCount(0);
});

test("a deadline shows an hour only when the mail names one", async ({ page }) => {
  await phone(page, "customerReplies");
  const rows = block(page).getByRole("listitem");
  // "오늘 중으로": the day alone.
  await expect(rows.nth(0).locator("time")).toHaveText(/^\d+월 \d+일$/);
  // "오늘 오후 5시까지": the day and the hour.
  await expect(rows.nth(1).locator("time")).toHaveText(/^\d+월 \d+일 (오전|오후) \d+:\d{2}$/);
});

test("a Gmail thread and a Naver mail can be marked done; other rows cannot", async ({ page }) => {
  await phone(page, "customerReplies");
  const section = block(page);
  const rows = section.getByRole("listitem");
  await expect(rows).toHaveCount(3);

  // Dated rows first (earliest due), then the undated quote request.
  await expect(rows.nth(0)).toContainText("오지훈");
  await expect(rows.nth(1)).toContainText("한서윤");
  await expect(rows.nth(2)).toContainText("마감이 없는 견적 요청");

  // No control on a row the server did not mark.
  await expect(rows.nth(0).getByRole("button")).toHaveCount(0);
  // The question follows what closing covers.
  await expect(rows.nth(1)).toContainText("이미 처리했나요?");
  await expect(rows.nth(2)).toContainText("다른 앱에서 답장했나요?");

  const mark = section.getByRole("button", { name: "완료로 표시: 한서윤" });
  const box = await mark.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  await mark.click();

  await expect(rows).toHaveCount(2);
  const notice = section.getByRole("status").filter({ hasText: "완료로 표시했어요" });
  await expect(notice).toContainText("한서윤");
  await expect(notice).toBeFocused();

  await notice.getByRole("button", { name: "되돌리기" }).click();
  await expect(rows).toHaveCount(3);
  await expect(notice).toHaveCount(0);
});

test("a row opens its mail", async ({ page }) => {
  await phone(page, "customerReplies");
  await block(page)
    .getByRole("link", { name: /오지훈/ })
    .click();
  await expect(page).toHaveURL(/\/mail\/creply-plain$/);
});

test("a list that cannot be read says so and can be asked again; the rest of Home stays", async ({
  page,
}) => {
  await phone(page, "customerRepliesError");
  await page.clock.runFor(10_000);
  const retry = block(page).getByRole("button", { name: "다시 시도" });
  await expect(retry).toBeVisible();
  await expect(page.getByRole("heading", { name: "홈" })).toBeVisible();
  await page.evaluate(() => {
    history.replaceState(history.state, "", location.pathname);
    sessionStorage.setItem("klorn-mock-scenario", "customerReplies");
  });
  await retry.click();
  await expect(block(page).getByRole("listitem")).toHaveCount(3);
});

test('a failed "mark as done" keeps the row and says that nothing was saved', async ({ page }) => {
  await phone(page, "customerRepliesSaveError");
  await block(page).getByRole("button", { name: "완료로 표시: 한서윤" }).click();
  await expect(block(page).getByRole("alert")).toContainText("저장하지 못했어요");
  await expect(block(page).getByRole("listitem")).toHaveCount(3);
});

test("the phone goes offline: the list that was read stays", async ({ page }) => {
  await phone(page, "customerReplies");
  await page.evaluate(() => {
    history.replaceState(history.state, "", location.pathname);
    sessionStorage.setItem("klorn-mock-scenario", "offline");
  });
  await page.clock.runFor(70_000);
  await expect(block(page).getByRole("listitem")).toHaveCount(3);
  await block(page).getByRole("button", { name: "완료로 표시: 한서윤" }).click();
  await expect(block(page).getByRole("alert")).toContainText("저장하지 못했어요");
});

test("in English nothing in the block stays Korean", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "languages", { get: () => ["en-US"] }),
  );
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "language", { get: () => "en-US" }),
  );
  await openApp(page, "/today?content=en", { scenario: "customerReplies" });
  await settle(page);
  const section = page.getByRole("region", { name: "Customers to reply to" });
  await expect(section.getByRole("listitem")).toHaveCount(3);
  // Mailbox names are the user's own.
  expect(
    await section.locator(".creply__title, .creply__due, .creply__question").allInnerTexts(),
  ).not.toContainEqual(expect.stringMatching(/[가-힣]/));
});

for (const width of [320, 1180]) {
  test(`the block fits ${width}px`, async ({ page }) => {
    await phone(page, "customerReplies");
    await page.setViewportSize({ width, height: 844 });
    await expect(block(page).getByRole("listitem")).toHaveCount(3);
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(wide).toBe(0);
  });
}
