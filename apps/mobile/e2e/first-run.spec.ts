/** First run (VITE_FIRST_RUN; here `?firstrun=1`): connect a mail account, then the lanes. */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

const connectTitle = (page: Page) =>
  page.getByRole("heading", { name: "메일 계정을 연결해 주세요" });
const sortingTitle = (page: Page) =>
  page.getByRole("heading", { name: "메일을 다섯 레인으로 나눠요" });

async function connectNaver(page: Page): Promise<void> {
  await page.getByRole("button", { name: "메일 계정 연결하기" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Google 캘린더")).toHaveCount(0);
  await sheet.getByRole("button", { name: /네이버/ }).click();
  await sheet.getByLabel("이메일 주소").fill("me@naver.example");
  await sheet.locator('input[type="password"]').fill("app-password");
  await sheet.locator('button[type="submit"]').click();
}

test("first run: connect, see the lanes, start; it does not come back", async ({ page }) => {
  await openApp(page, "/today?firstrun=1", { scenario: "noAccounts" });
  await expect(connectTitle(page)).toBeFocused();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await connectNaver(page);
  await expect(sortingTitle(page)).toBeFocused();
  await expect(page.getByText(/지금까지 \d+통을 나눴어요/)).toBeVisible();
  await expect(page.locator(".first-run__lane")).toHaveCount(5);
  await page.getByRole("button", { name: "Klorn 시작하기" }).click();
  await expect(page.locator(".first-run")).toHaveCount(0);
  await expect(page.getByRole("navigation").first()).toBeVisible();

  await page.reload();
  await settle(page);
  await expect(page.locator(".first-run")).toHaveCount(0);
});

test("first run: Later opens the app at once and is remembered", async ({ page }) => {
  await openApp(page, "/today?firstrun=1", { scenario: "noAccounts" });
  await page.getByRole("button", { name: "나중에" }).click();
  await expect(page.getByRole("navigation").first()).toBeVisible();
  await page.reload();
  await settle(page);
  await expect(connectTitle(page)).toHaveCount(0);
});

test("first run: closed half-way, it is there again next time", async ({ page }) => {
  await openApp(page, "/today?firstrun=1", { scenario: "noAccounts" });
  await expect(connectTitle(page)).toBeVisible();
  await page.reload();
  await expect(connectTitle(page)).toBeVisible();
});

test("first run: opening another screen closes it for now, not for good", async ({ page }) => {
  await openApp(page, "/today?firstrun=1", { scenario: "noAccounts" });
  await expect(connectTitle(page)).toBeVisible();
  await page.evaluate(() => {
    window.history.pushState(null, "", "/settings/plans");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.locator(".first-run")).toHaveCount(0);
  await expect(page.getByRole("navigation").first()).toBeVisible();
  await openApp(page, "/today?firstrun=1", { scenario: "noAccounts" });
  await expect(connectTitle(page)).toBeVisible();
});

test("first run: not for a user who has to reconnect Google", async ({ page }) => {
  await openApp(page, "/today?firstrun=1", { scenario: "needsReconnect" });
  await settle(page);
  await expect(page.getByRole("navigation").first()).toBeVisible();
  await expect(page.locator(".first-run")).toHaveCount(0);
});

test("first run: a cached answer does not decide, the server does", async ({ page }) => {
  await openApp(page, "/today", { scenario: "noAccounts" });
  await settle(page);
  // Mail was connected elsewhere since; the cache still says there is none.
  await page.waitForTimeout(1500);
  await openApp(page, "/today?firstrun=1", { scenario: "default" });
  await settle(page);
  await expect(page.locator(".first-run")).toHaveCount(0);
});

test("first run: the notification question waits until it is closed", async ({ page }) => {
  await openApp(page, "/today?firstrun=1&priming=1", { scenario: "noAccounts" });
  await expect(connectTitle(page)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "나중에" }).click();
  await expect(page.getByRole("dialog", { name: "꼭 필요할 때만 울려요" })).toBeVisible();
});

test("first run: not for a user with mail, not without the flag, not when the server fails", async ({
  page,
}) => {
  await openApp(page, "/today?firstrun=1");
  await settle(page);
  await expect(page.locator(".first-run")).toHaveCount(0);
  await openApp(page, "/today", { scenario: "noAccounts" });
  await settle(page);
  await expect(page.locator(".first-run")).toHaveCount(0);
  await openApp(page, "/today?firstrun=1", { scenario: "error" });
  await expect(page.getByRole("navigation").first()).toBeVisible();
  await expect(page.locator(".first-run")).toHaveCount(0);
});
