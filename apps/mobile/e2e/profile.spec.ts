/** Settings → Profile and data (VITE_PROFILE_DATA, on in mock mode). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function open(page: Page, scenario = "default", width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, "/settings/profile", { scenario, insets: "47,0,34,0" });
  await settle(page);
}

const log = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __klornAccountMock: { log: string[] } }).__klornAccountMock.log,
  );

async function fill(page: Page, current: string | null, next: string, again = next) {
  if (current !== null) await page.getByLabel("현재 비밀번호").fill(current);
  await page.getByLabel(/^새 비밀번호(?! 확인)/).fill(next);
  await page.getByLabel("새 비밀번호 확인").fill(again);
}

test("Settings leads there, and a new name shows on Settings", async ({ page }) => {
  await openApp(page, "/settings");
  await settle(page);
  await page.getByRole("link", { name: "프로필과 데이터" }).click();
  const save = page.getByRole("button", { name: "이름 저장" });
  await expect(save).toBeDisabled();
  await page.getByLabel("이름", { exact: true }).fill("  새 이름 ");
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: "이름을 저장했어요" })).toBeVisible();
  await page.locator(".settings__back").click();
  await expect(page.locator(".set-profile")).toContainText("새 이름");
});

test("a wrong current password is said, and does not sign the user out", async ({ page }) => {
  await open(page);
  await fill(page, "wrong", "new-password-1", "new-password-2");
  const save = page.getByRole("button", { name: "비밀번호 바꾸기" });
  await save.click();
  await expect(page.getByRole("alert")).toHaveText("새 비밀번호 두 개가 서로 달라요.");
  await fill(page, "wrong", "new-password-1");
  await save.click();
  await expect(page.getByRole("alert")).toHaveText("현재 비밀번호가 맞지 않아요.");
  await expect(page.getByRole("heading", { name: "프로필과 데이터" })).toBeVisible();
  expect(await log(page)).toEqual([]);
});

test("a changed password signs out here and says why", async ({ page }) => {
  await open(page);
  await fill(page, "correct-horse", "new-password-1");
  await page.getByRole("button", { name: "비밀번호 바꾸기" }).click();
  await expect(page.getByText("비밀번호를 바꿨어요. 새 비밀번호로 로그인해 주세요.")).toBeVisible();
  expect(await log(page)).toEqual(["change-password"]);
});

test("an account without a password sets a first one and stays signed in", async ({ page }) => {
  await open(page, "noPassword");
  await expect(page.getByLabel("현재 비밀번호")).toHaveCount(0);
  await fill(page, null, "new-password-1");
  await page.getByRole("button", { name: "비밀번호 만들기" }).click();
  await expect(page.getByRole("status").filter({ hasText: "비밀번호를 만들었어요" })).toBeVisible();
  await expect(page.getByLabel("현재 비밀번호")).toBeVisible();
});

test("a lost answer says it is unknown, for the name and the password", async ({ page }) => {
  await open(page, "profileLost");
  await page.getByLabel("이름", { exact: true }).fill("새 이름");
  await page.getByRole("button", { name: "이름 저장" }).click();
  await expect(page.getByRole("alert")).toContainText("저장됐는지 알 수 없어요");
  await fill(page, "correct-horse", "new-password-1");
  await page.getByRole("button", { name: "비밀번호 바꾸기" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "알 수 없어요" }).last()).toBeVisible();
});

test("the copy of the data is a file named by its day", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true });
  });
  await open(page);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "사본 받기" }).click();
  expect((await download).suggestedFilename()).toMatch(/^klorn-export-\d{4}-\d\d-\d\d\.json$/);
});

test("320pt: nothing is cut and the buttons are 44pt tall", async ({ page }) => {
  await open(page, "default", 320);
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(wide).toBe(false);
  for (const b of await page.locator(".profile-form button").all()) {
    expect((await b.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
});
