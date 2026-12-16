/**
 * Stage 3: long-press the app icon — New mail, Approvals, Search. A browser
 * has no app icon; the `klorn:quick-action` event stands in for the native
 * ai.klorn.app://quick/<action> URL and runs the same path.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function phone(page: Page, path: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, path, { insets: "47,0,34,0" });
  await settle(page);
}

const quick = (page: Page, action: string) =>
  page.evaluate((a) => {
    window.dispatchEvent(new CustomEvent("klorn:quick-action", { detail: a }));
  }, action);

test("New mail opens Mail with a new message", async ({ page }) => {
  await phone(page, "/today");
  await quick(page, "compose");
  await expect(page).toHaveURL(/\/mail(\?|$)/);
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer).toBeVisible();
  await expect(composer.getByLabel("받는 사람", { exact: true })).toBeFocused();
});

test("New mail works while Mail is already showing", async ({ page }) => {
  await phone(page, "/mail");
  await quick(page, "compose");
  await expect(page.getByRole("dialog", { name: "새 메일" })).toBeVisible();
});

test("Approvals opens the approval list", async ({ page }) => {
  await phone(page, "/calendar");
  await quick(page, "approvals");
  await expect(page).toHaveURL(/\/assistant\/approvals/);
});

test("Search opens the search sheet", async ({ page }) => {
  await phone(page, "/calendar");
  await quick(page, "search");
  const sheet = page.getByRole("dialog", { name: "검색" });
  await expect(sheet.getByRole("searchbox")).toBeVisible();
});

test("Siri's \"what's urgent\" opens Mail on the PUSH lane", async ({ page }) => {
  await phone(page, "/calendar");
  await quick(page, "urgent");
  await expect(page).toHaveURL(/\/mail\?lane=PUSH/);
  await expect(page.getByRole("tab", { name: /PUSH/, selected: true })).toBeVisible();
});

test("an unknown action does nothing", async ({ page }) => {
  await phone(page, "/calendar");
  await quick(page, "send");
  await expect(page).toHaveURL(/\/calendar/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
