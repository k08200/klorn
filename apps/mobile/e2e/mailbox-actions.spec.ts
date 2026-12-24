/**
 * Star, Archive and Move to trash (VITE_MAILBOX_ACTIONS, on in mock mode):
 * in the row's sheet and the reader's More, never a gesture. The mailbox is
 * asked only once the 5 s undo window closes.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";
import { mockState } from "./mail-helpers";

async function phone(page: Page, path: string, scenario = "default") {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, path, { scenario, insets: "47,0,34,0" });
  await settle(page);
}

const row = (page: Page, name: RegExp) => page.getByRole("link", { name }).first();

async function rowSheet(page: Page) {
  await page.getByRole("button", { name: /포트폴리오 피드백 부탁드려요 동작/ }).focus();
  await page.keyboard.press("Enter");
  return page.getByRole("dialog", { name: "메일 동작" });
}

test("archive from the row sheet: the row leaves, the mailbox is asked after 5 s", async ({
  page,
}) => {
  await phone(page, "/mail");
  await (await rowSheet(page)).getByRole("button", { name: /^보관/ }).click();
  await expect(row(page, /포트폴리오 피드백/)).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "보관했어요" })).toBeVisible();
  expect((await mockState(page)).moved).toEqual([]);
  await page.clock.runFor(5_200);
  await expect
    .poll(async () => (await mockState(page)).moved.map(([, how]) => how))
    .toEqual(["archive"]);
  expect((await mockState(page)).dismissed).toEqual([]);
});

test("undo inside the window brings the mail back and never asks the mailbox", async ({ page }) => {
  await phone(page, "/mail");
  await (await rowSheet(page)).getByRole("button", { name: /^휴지통으로 옮기기/ }).click();
  await expect(row(page, /포트폴리오 피드백/)).toHaveCount(0);
  await page.getByRole("button", { name: "실행 취소" }).click();
  await expect(row(page, /포트폴리오 피드백/)).toBeVisible();
  await page.clock.runFor(6_000);
  expect((await mockState(page)).moved).toEqual([]);
});

test("trash from the reader's More closes the mail and moves it", async ({ page }) => {
  await phone(page, "/mail/email-att-meet-1");
  await page.getByRole("button", { name: "더보기" }).click();
  const sheet = page.getByRole("dialog", { name: "메일 동작" });
  await sheet.getByRole("button", { name: /^휴지통으로 옮기기/ }).click();
  await expect(page).toHaveURL(/\/mail$/);
  await page.clock.runFor(5_200);
  await expect
    .poll(async () => (await mockState(page)).moved)
    .toEqual([["email-att-meet-1", "trash"]]);
});

test("a star shows on the row and can be removed from the reader", async ({ page }) => {
  await phone(page, "/mail/email-att-meet-1");
  const more = page.getByRole("button", { name: "더보기" });
  await more.click();
  await page.getByRole("button", { name: "별표", exact: true }).click();
  await expect.poll(async () => (await mockState(page)).starred).toEqual(["email-att-meet-1"]);
  await more.click();
  await expect(page.getByRole("button", { name: "별표 빼기" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "메일", exact: true }).first().click();
  await expect(page.getByRole("link", { name: /별표, .*Mark Chen/ })).toBeVisible();
});

test("a refusal puts the mail back and says nothing changed", async ({ page }) => {
  await phone(page, "/mail", "mailboxRefused");
  await (await rowSheet(page)).getByRole("button", { name: /^보관/ }).click();
  await page.clock.runFor(5_200);
  await expect(page.getByText("이 계정에서는 아직 할 수 없어요. 바뀐 건 없어요.")).toBeVisible();
  await expect(row(page, /포트폴리오 피드백/)).toBeVisible();
});

test("the reader's More keeps 44px and fits a 320px phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openApp(page, "/mail/email-att-meet-1");
  await settle(page);
  const box = await page.getByRole("button", { name: "더보기" }).boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide).toBeLessThanOrEqual(320);
});
