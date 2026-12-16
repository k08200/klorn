/**
 * Stage 4: hardware-keyboard shortcuts on iPad / Fold. Chromium on Linux is
 * not an Apple keyboard, so the modifier is Ctrl here (⌘ on iPad).
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function tablet(page: Page, path: string) {
  await page.setViewportSize({ width: 1366, height: 1024 });
  await openApp(page, path);
  await settle(page);
}

test("Ctrl+number switches tabs", async ({ page }) => {
  await tablet(page, "/today");
  await page.keyboard.press("Control+3");
  await expect(page).toHaveURL(/\/calendar/);
  await page.keyboard.press("Control+2");
  await expect(page).toHaveURL(/\/mail/);
  await page.keyboard.press("Control+1");
  await expect(page).toHaveURL(/\/today/);
});

test("a bare digit does nothing", async ({ page }) => {
  await tablet(page, "/today");
  await page.keyboard.press("3");
  await expect(page).toHaveURL(/\/today/);
});

test("Ctrl+N opens a new email, Ctrl+F search", async ({ page }) => {
  await tablet(page, "/calendar");
  await page.keyboard.press("Control+n");
  await expect(page.getByRole("dialog", { name: "새 메일" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Control+f");
  await expect(page.getByRole("dialog", { name: "검색" }).getByRole("searchbox")).toBeVisible();
});

test("shortcuts stay quiet while a sheet is open", async ({ page }) => {
  await tablet(page, "/mail");
  await page.keyboard.press("Control+n");
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer).toBeVisible();
  await page.keyboard.press("Control+3");
  await expect(page).toHaveURL(/\/mail/);
  await expect(composer).toBeVisible();
});

test("Ctrl+/ and the Settings row show the shortcut list", async ({ page }) => {
  await tablet(page, "/today");
  await page.keyboard.press("Control+/");
  const sheet = page.getByRole("dialog", { name: "키보드 단축키" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("다음 메일")).toBeVisible();
  await expect(sheet.locator("kbd", { hasText: "Ctrl" }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await page.goto("/settings");
  await settle(page);
  await page.getByRole("button", { name: "키보드 단축키" }).click();
  await expect(page.getByRole("dialog", { name: "키보드 단축키" })).toBeVisible();
});

test("Ctrl+↓ / Ctrl+↑ step through mail, Escape closes it", async ({ page }) => {
  await tablet(page, "/mail");
  await page.keyboard.press("Control+ArrowDown");
  await expect(page).toHaveURL(/\/mail\/[^/?]+/);
  const first = page.url();
  await page.keyboard.press("Control+ArrowDown");
  await expect(page).not.toHaveURL(first);
  await page.keyboard.press("Control+ArrowUp");
  await expect(page).toHaveURL(first);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/mail(\?|$)/);
});

test("Ctrl+L opens the lane sheet for the open mail", async ({ page }) => {
  await tablet(page, "/mail");
  await page.keyboard.press("Control+ArrowDown");
  await expect(page).toHaveURL(/\/mail\/[^/?]+/);
  await page.keyboard.press("Control+l");
  await expect(page.getByRole("dialog", { name: "레인 옮기기" })).toBeVisible();
});
