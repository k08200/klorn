/**
 * Star, Archive and Move to trash (VITE_MAILBOX_ACTIONS, on in mock mode):
 * in the row's sheet and the reader's More, never a gesture. The server is asked
 * at once; "moved" shows only after it confirmed, and undo is the server's.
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

/** Keep the server's answer back until `release`. */
async function holdMove(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __klornHoldMove: Promise<void>; __release: () => void };
    w.__klornHoldMove = new Promise((done) => {
      w.__release = done;
    });
  });
  return () => page.evaluate(() => (window as unknown as { __release: () => void }).__release());
}

test("archive: the row leaves at once, 'archived' shows only after the server confirmed", async ({
  page,
}) => {
  await phone(page, "/mail");
  const release = await holdMove(page);
  await (await rowSheet(page)).getByRole("button", { name: /^보관/ }).click();
  await expect(row(page, /포트폴리오 피드백/)).toHaveCount(0);
  const told = page.getByRole("status").filter({ hasText: "보관했어요" });
  await expect(told).toHaveCount(0);
  await release();
  await expect(told).toBeVisible();
  expect((await mockState(page)).moved.map(([, how]) => how)).toEqual(["archive"]);
  expect((await mockState(page)).dismissed).toEqual([]);
  await page.clock.runFor(6_000);
  await expect(row(page, /포트폴리오 피드백/)).toHaveCount(0);
});

test("undo asks the server to bring the mail back", async ({ page }) => {
  await phone(page, "/mail");
  await (await rowSheet(page)).getByRole("button", { name: /^휴지통으로 옮기기/ }).click();
  await expect(row(page, /포트폴리오 피드백/)).toHaveCount(0);
  await page.getByRole("button", { name: "실행 취소" }).click();
  await expect(row(page, /포트폴리오 피드백/)).toBeVisible();
  expect((await mockState(page)).moved).toEqual([]);
});

test("the app is killed before the server answered: the mail is not hidden for good", async ({
  page,
}) => {
  await phone(page, "/mail");
  await holdMove(page);
  await (await rowSheet(page)).getByRole("button", { name: /^휴지통으로 옮기기/ }).click();
  await expect(row(page, /포트폴리오 피드백/)).toHaveCount(0);
  const until = await page.evaluate(() => {
    const raw = Object.entries(localStorage).find(([k]) => k.includes("klorn-mail-hidden-v1"));
    return (JSON.parse(raw?.[1] ?? "[]") as Array<[string, number]>)[0]?.[1];
  });
  expect(
    (until ?? Number.POSITIVE_INFINITY) - (await page.evaluate(() => Date.now())),
  ).toBeLessThan(2 * 60_000 + 1);
  // The request never landed: the reloaded mock still has the mail.
  await page.reload();
  // Two minutes, and one more: the list reads the time once a minute.
  await page.clock.runFor(190_000);
  // The tab bar's own links: a mail in the list can have "캘린더" in its name too.
  const tabs = page.locator(".tabbar");
  await tabs.getByRole("link", { name: "캘린더" }).click();
  await tabs.getByRole("link", { name: "메일" }).click();
  await expect(row(page, /포트폴리오 피드백/)).toBeVisible();
});

test("a mail that had already changed comes back with the truth, not 'moved'", async ({ page }) => {
  await phone(page, "/mail", "mailboxGone");
  await (await rowSheet(page)).getByRole("button", { name: /^휴지통으로 옮기기/ }).click();
  await expect(page.getByText("이 메일은 이미 바뀌어 있었어요.")).toBeVisible();
  await expect(page.getByText("휴지통으로 옮겼어요")).toHaveCount(0);
  await expect(row(page, /포트폴리오 피드백/)).toBeVisible();
});

test("trash from the reader's More closes the mail and moves it", async ({ page }) => {
  await phone(page, "/mail/email-att-meet-1");
  await page.getByRole("button", { name: "더보기" }).click();
  const sheet = page.getByRole("dialog", { name: "메일 동작" });
  await sheet.getByRole("button", { name: /^휴지통으로 옮기기/ }).click();
  await expect(page).toHaveURL(/\/mail$/);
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

test("Escape closes a sheet from the moment it is on screen", async ({ page }) => {
  await phone(page, "/mail/email-att-meet-1");
  await page.evaluate(() => {
    new MutationObserver((_, watch) => {
      if (!document.querySelector("[role=dialog]")) return;
      watch.disconnect();
      const press = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
      document.body.dispatchEvent(press);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole("button", { name: "더보기" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "더보기" })).toBeVisible();
  await expect(page).toHaveURL(/email-att-meet-1/);
});

test("a refusal puts the mail back and says nothing changed", async ({ page }) => {
  await phone(page, "/mail", "mailboxRefused");
  await (await rowSheet(page)).getByRole("button", { name: /^보관/ }).click();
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

test("an account waiting for a reconnect is told so, and nothing is sent", async ({ page }) => {
  await phone(page, "/mail/email-gureum-1");
  await page.getByRole("button", { name: "더보기" }).click();
  await page.getByRole("button", { name: /^보관/ }).click();
  await expect(page.getByText("이 계정을 먼저 다시 연결해 주세요. 바뀐 건 없어요.")).toBeVisible();
  await expect(page).toHaveURL(/\/mail\/email-gureum-1/);
  expect((await mockState(page)).moved).toEqual([]);
});
