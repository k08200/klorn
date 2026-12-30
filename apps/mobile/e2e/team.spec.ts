/** Settings → Team (VITE_TEAM_ADMIN, on in mock mode). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function open(page: Page, scenario = "default", path = "/settings/team", width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, path, { scenario, insets: "47,0,34,0" });
  await settle(page);
}

const invite = async (page: Page, email: string) => {
  await page.getByRole("textbox", { name: "이메일 주소" }).fill(email);
  await page.getByRole("button", { name: "초대 보내기" }).click();
};
const pending = (page: Page) => page.getByRole("list", { name: "대기 중인 초대" });

test("an owner invites by email and takes an invite back", async ({ page }) => {
  await open(page, "default", "/settings");
  await page.getByRole("link", { name: "팀 설정" }).last().click();
  await expect(page.getByRole("heading", { name: "한빛", level: 1 })).toBeVisible();
  await invite(page, "minjun@hanbit.example");
  await expect(page.getByRole("alert")).toHaveText("이미 팀에 있는 사람이에요.");
  await invite(page, "acme");
  await expect(page.getByRole("alert")).toHaveText("이메일 주소를 확인해 주세요.");
  await invite(page, "new@acme.com");
  await expect(pending(page).getByText("new@acme.com")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "이메일 주소" })).toHaveValue("");
  await pending(page).getByRole("button", { name: "new@acme.com 초대 취소" }).click();
  await expect(pending(page).getByText("new@acme.com")).toHaveCount(0);
  await expect(pending(page).getByText("sora@hanbit.example")).toBeVisible();
});

test("removing a member asks first; the owner cannot be removed", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("button", { name: /Jisu Shin/ })).toHaveCount(0);
  await page.getByRole("button", { name: "김민준 내보내기" }).click();
  const sheet = page.getByRole("dialog", { name: "김민준 님을 내보낼까요?" });
  await expect(page.getByText("minjun@hanbit.example")).toBeVisible();
  await sheet.getByRole("button", { name: "내보내기" }).click();
  await expect(page.getByText("김민준 님을 내보냈어요.")).toBeVisible();
  await expect(page.getByText("minjun@hanbit.example")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "멤버 · 6" })).toBeVisible();
});

test("a member shares free/busy or not, and can leave; no owner tools", async ({ page }) => {
  await open(page, "orgMember");
  await expect(page.getByRole("button", { name: "초대 보내기" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /내보내기/ })).toHaveCount(0);
  const share = page.getByRole("switch", { name: /바쁨 여부/ });
  await expect(share).toBeChecked();
  await share.click();
  await expect(share).not.toBeChecked();
  await page.getByRole("button", { name: "팀 나가기" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "팀 나가기" }).click();
  await expect(page.getByRole("heading", { name: "설정", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "팀 설정" })).toHaveCount(0);
});

test("without an answer it says unknown and reads the team again", async ({ page }) => {
  await open(page, "orgLost");
  await invite(page, "new@acme.com");
  await expect(page.getByRole("alert")).toContainText("알 수 없어요");
  await expect(pending(page).getByText("new@acme.com")).toBeVisible();
});

test("outside a team, or with teams off, the address shows Settings", async ({ page }) => {
  for (const scenario of ["empty", "featuresOff"]) {
    await open(page, scenario);
    await expect(page.getByRole("heading", { name: "설정", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "팀 설정" })).toHaveCount(0);
  }
});

test("the screen fits a 320px phone", async ({ page }) => {
  await open(page, "default", "/settings/team", 320);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide).toBeLessThanOrEqual(320);
});
