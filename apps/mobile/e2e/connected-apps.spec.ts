/** Settings → Connected apps (VITE_CONNECTED_APPS, on in mock mode). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function open(page: Page, path: string, scenario = "default", width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, path, { scenario, insets: "47,0,34,0" });
  await settle(page);
}

const APPS = "/settings/connected-apps";
const disconnect = (page: Page, name: RegExp) => page.getByRole("button", { name });

test("Settings opens the list; an app leaves it only after the confirmation", async ({ page }) => {
  await open(page, "/settings");
  await page.getByRole("link", { name: "연결된 앱" }).click();
  await expect(page.getByText("ChatGPT")).toBeVisible();
  await expect(page.getByText("아직 사용하지 않음")).toBeVisible();
  await disconnect(page, /ChatGPT 연결 해제$/).click();
  const sheet = page.getByRole("dialog", { name: "ChatGPT 연결을 해제할까요?" });
  await expect(sheet.getByText(/이미 읽은 내용은 삭제되지 않아요/)).toBeVisible();
  // Still listed behind the question (that part of the page is inert meanwhile).
  await expect(page.locator(".set-list").getByText("ChatGPT")).toBeVisible();
  await sheet.getByRole("button", { name: "연결 해제" }).click();
  await expect(page.getByText("ChatGPT 연결을 해제했어요.")).toBeVisible();
  await expect(disconnect(page, /ChatGPT 연결 해제$/)).toHaveCount(0);
  await expect(disconnect(page, /Claude 연결 해제$/)).toBeVisible();
});

test("a failed disconnect says that the app may still have access", async ({ page }) => {
  await open(page, APPS, "appsDown");
  await disconnect(page, /Claude 연결 해제$/).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "연결 해제" }).click();
  await expect(sheet.getByRole("alert")).toContainText("아직 접근할 수 있을지도 몰라요");
  await page.keyboard.press("Escape");
  await expect(disconnect(page, /Claude 연결 해제$/)).toBeVisible();
});

test("a list that cannot load is not called empty", async ({ page }) => {
  await open(page, APPS, "error");
  await expect(page.getByText(/연결된 앱이 있다면 아직 메일과 캘린더를/)).toBeVisible();
  await expect(page.getByText("연결된 앱이 없어요")).toHaveCount(0);
});

test("with the server's switch off neither the row nor the address opens it", async ({ page }) => {
  await open(page, "/settings", "featuresOff");
  await expect(page.getByRole("link", { name: "연결된 앱" })).toHaveCount(0);
  await open(page, APPS, "featuresOff");
  await expect(page.getByRole("heading", { name: "설정", level: 1 })).toBeVisible();
});

test("the list fits a 320px phone", async ({ page }) => {
  await open(page, APPS, "default", 320);
  await expect(page.getByText("ChatGPT")).toBeVisible();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide).toBeLessThanOrEqual(320);
});
