/**
 * Stage 3: "Send with Klorn" — text or a link shared from another app opens a
 * new mail with it filled in. A browser has no share sheet; the `klorn:share`
 * event stands in for the native KlornShare plugin and runs the same path.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function phone(page: Page, path: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, path, { insets: "47,0,34,0" });
  await settle(page);
}

const share = (page: Page, detail: unknown) =>
  page.evaluate((d) => {
    window.dispatchEvent(new CustomEvent("klorn:share", { detail: d }));
  }, detail);

test("a shared link opens a new mail with the page title and link", async ({ page }) => {
  await phone(page, "/today");
  await share(page, {
    subject: "Quarterly plan",
    text: "Worth a read",
    url: "https://example.com/plan",
  });
  await expect(page).toHaveURL(/\/mail(\?|$)/);
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer).toBeVisible();
  await expect(composer.getByLabel("제목")).toHaveValue("Quarterly plan");
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue(
    "Worth a read\n\nhttps://example.com/plan",
  );
  await expect(composer.getByLabel("받는 사람", { exact: true })).toHaveValue("");
});

test("shared text works while Mail is already showing", async ({ page }) => {
  await phone(page, "/mail");
  await share(page, { text: "Call the venue before Friday" });
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue(
    "Call the venue before Friday",
  );
});

test("an empty share does nothing", async ({ page }) => {
  await phone(page, "/calendar");
  await share(page, { text: "   ", url: "javascript:alert(1)" });
  await expect(page).toHaveURL(/\/calendar/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
