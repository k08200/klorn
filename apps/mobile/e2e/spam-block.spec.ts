/** Report spam, Block sender and Settings → Blocked senders (VITE_SPAM_BLOCK, on in mock mode). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";
import { mockState } from "./mail-helpers";

async function phone(page: Page, path: string, scenario = "default", width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, path, { scenario, insets: "47,0,34,0" });
  await settle(page);
}

const row = (page: Page) => page.getByRole("link", { name: /포트폴리오 피드백/ }).first();

async function menu(page: Page, item: string) {
  await page.getByRole("button", { name: /포트폴리오 피드백 부탁드려요 동작/ }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "메일 동작" }).getByRole("button", { name: item }).click();
}

const blockSheet = (page: Page) => page.getByRole("dialog", { name: "보낸 사람 차단" });

test("report spam moves the mail once the server confirmed, and undo brings it back", async ({
  page,
}) => {
  await phone(page, "/mail");
  await menu(page, "스팸 신고");
  await expect(page.getByRole("status").filter({ hasText: "스팸으로 신고했어요" })).toBeVisible();
  expect((await mockState(page)).moved.map(([, how]) => how)).toEqual(["spam"]);
  await page.getByRole("button", { name: "실행 취소" }).click();
  await expect(row(page)).toBeVisible();
});

test("block: nothing is written before the button; then the mail here moves too", async ({
  page,
}) => {
  await phone(page, "/mail");
  await menu(page, "보낸 사람 차단");
  const sheet = blockSheet(page);
  await expect(sheet.getByRole("radio", { name: /만/ })).toBeChecked();
  expect((await mockState(page)).moved).toEqual([]);
  await sheet.getByRole("radio", { name: "휴지통" }).click();
  await sheet.getByRole("button", { name: "차단", exact: true }).click();
  await expect(page.getByText(/차단하고 메일 \d+개를 옮겼어요/)).toBeVisible();
  await expect(row(page)).toHaveCount(0);
  expect(new Set((await mockState(page)).moved.map(([, how]) => how))).toEqual(new Set(["trash"]));
});

test("a refused block changes nothing and says why in the app's language", async ({ page }) => {
  await phone(page, "/mail", "blockRefused");
  await menu(page, "보낸 사람 차단");
  await blockSheet(page).getByRole("button", { name: "차단", exact: true }).click();
  await expect(blockSheet(page).getByRole("alert")).toHaveText("내 주소는 차단할 수 없어요.");
  expect((await mockState(page)).moved).toEqual([]);
});

test("settings lists the block, and unblocking can bring the mail back", async ({ page }) => {
  await phone(page, "/mail");
  await menu(page, "보낸 사람 차단");
  await blockSheet(page).getByRole("button", { name: "차단", exact: true }).click();
  await expect(row(page)).toHaveCount(0);
  // In-app navigation: a reload would start the mock over.
  await page.evaluate(() => {
    window.history.pushState(null, "", "/settings/blocked-senders");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.getByRole("button", { name: /차단 해제$/ }).click();
  const sheet = page.getByRole("dialog", { name: "차단을 해제할까요?" });
  await sheet.getByRole("switch", { name: /옮긴 메일도 되돌리기/ }).click();
  await sheet.getByRole("button", { name: "차단 해제" }).click();
  await expect(page.getByText(/옮긴 메일을 되돌리는 중이에요/)).toBeVisible();
  await expect(page.getByText("차단한 사람이 없어요")).toBeVisible();
  expect((await mockState(page)).moved).toEqual([]);
});

test("with the server's flags off neither action nor the settings row shows", async ({ page }) => {
  await phone(page, "/mail", "featuresOff");
  await page.getByRole("button", { name: /포트폴리오 피드백 부탁드려요 동작/ }).focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "메일 동작" });
  await expect(sheet.getByRole("button", { name: /^별표/ })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "스팸 신고" })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "보낸 사람 차단" })).toHaveCount(0);
  await phone(page, "/settings", "featuresOff");
  await expect(page.getByRole("link", { name: "차단한 사람" })).toHaveCount(0);
  // Its address does not open the screen either.
  await phone(page, "/settings/blocked-senders", "featuresOff");
  await expect(page.getByRole("heading", { name: "설정", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "차단한 사람" })).toHaveCount(0);
});

test("a lost answer never says that nothing changed, and the lists are read again", async ({
  page,
}) => {
  await phone(page, "/mail", "blockLost");
  await menu(page, "보낸 사람 차단");
  await blockSheet(page).getByRole("button", { name: "차단", exact: true }).click();
  await expect(page.getByText(/차단이 됐는지 알 수 없어요/)).toBeVisible();
  await expect(blockSheet(page)).toHaveCount(0);
  // The server had moved the mail: the refreshed list shows it.
  await expect(row(page)).toHaveCount(0);
  await page.evaluate(() => {
    window.history.pushState(null, "", "/settings/blocked-senders");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.getByRole("button", { name: /차단 해제$/ }).click();
  const sheet = page.getByRole("dialog", { name: "차단을 해제할까요?" });
  await sheet.getByRole("button", { name: "차단 해제" }).click();
  await expect(page.getByText(/해제됐는지 알 수 없어요/)).toBeVisible();
  await expect(page.getByText("차단한 사람이 없어요")).toBeVisible();
});

test("the block sheet fits a 320px phone", async ({ page }) => {
  await phone(page, "/mail", "default", 320);
  await menu(page, "보낸 사람 차단");
  const go = blockSheet(page).getByRole("button", { name: "차단", exact: true });
  await expect(go).toBeInViewport();
  expect((await go.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
