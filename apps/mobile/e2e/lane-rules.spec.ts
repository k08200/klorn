/** Settings → Lane rules (VITE_LANE_RULES, on in mock mode). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function rules(page: Page, scenario = "default", width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, "/settings/lane-rules", { scenario, insets: "47,0,34,0" });
  await settle(page);
}

const list = (page: Page) => page.getByRole("list", { name: "레인 규칙" });
const rule = (page: Page, name: RegExp) => list(page).getByRole("button", { name });

async function add(page: Page, target: string, lane: string) {
  await page.getByRole("button", { name: "규칙 추가" }).click();
  const sheet = page.getByRole("dialog", { name: "규칙 추가" });
  await expect(sheet.getByRole("textbox")).toBeFocused();
  await sheet.getByRole("textbox").fill(target);
  await sheet.getByRole("radio", { name: new RegExp(`^${lane}`) }).check();
  return sheet;
}

test("Settings opens the rules; one address gets its lane", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/settings", { insets: "47,0,34,0" });
  await page.getByRole("link", { name: "레인 규칙" }).click();
  await expect(rule(page, /@hanbit\.example.*PUSH/)).toBeVisible();
  const sheet = await add(page, "Name@Acme.com", "INFO");
  await expect(sheet.getByText("name@acme.com에서 오는 메일만")).toBeVisible();
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(rule(page, /name@acme\.com.*INFO/)).toBeVisible();
  await expect(page.getByText("name@acme.com 메일은 이제 INFO에 둬요.")).toBeVisible();
});

test("a second rule for the same domain says that it replaces the first", async ({ page }) => {
  await rules(page);
  const sheet = await add(page, "hanbit.example", "QUEUE");
  await expect(sheet.getByText(/이미 PUSH 규칙이 있어요/)).toBeVisible();
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(rule(page, /@hanbit\.example/)).toHaveCount(1);
  await expect(rule(page, /@hanbit\.example.*QUEUE/)).toBeVisible();
});

test("a rule can be changed and deleted", async ({ page }) => {
  await rules(page);
  await rule(page, /billing@cloudpay/).click();
  const sheet = page.getByRole("dialog", { name: "규칙 바꾸기" });
  await expect(sheet.getByRole("radio", { name: /^INFO/ })).toBeFocused();
  await expect(sheet.getByRole("button", { name: "저장" })).toBeDisabled();
  await sheet.getByRole("radio", { name: /^SILENT/ }).check();
  await sheet.getByRole("button", { name: "저장" }).click();
  await rule(page, /billing@cloudpay.*SILENT/).click();
  await sheet.getByRole("button", { name: "규칙 삭제" }).click();
  await expect(rule(page, /billing@cloudpay/)).toHaveCount(0);
});

test("a wrong entry and a shared mail service are refused in plain words", async ({ page }) => {
  await rules(page);
  const sheet = await add(page, "acme", "INFO");
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("이메일 주소나 도메인을 확인해 주세요.");
  await sheet.getByRole("textbox").fill("gmail.com");
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(sheet.getByRole("alert")).toContainText("여러 사람이 함께 쓰는 메일 서비스");
  await expect(rule(page, /gmail/)).toHaveCount(0);
});

test("without an answer it says unknown and reads the rules again", async ({ page }) => {
  await rules(page, "ruleLost");
  const sheet = await add(page, "acme.com", "INFO");
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(page.getByText(/바뀌었는지 알 수 없어요/)).toBeVisible();
  // Not a tick: nobody knows yet whether it was done.
  await expect(page.locator(".snackbar[data-icon]")).toHaveAttribute("data-icon", "info");
  await expect(rule(page, /@acme\.com.*INFO/)).toBeVisible();
});

test("a blocked sender's rule leads to Blocked senders and is not replaced", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/mail", { insets: "47,0,34,0" });
  await settle(page);
  await page.getByRole("button", { name: /포트폴리오 피드백 부탁드려요 동작/ }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "보낸 사람 차단" }).click();
  await page.getByRole("button", { name: "차단", exact: true }).click();
  await expect(page.getByText(/차단하고 메일/)).toBeVisible();
  await page.evaluate(() => {
    window.history.pushState(null, "", "/settings/lane-rules");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  const blocked = list(page).getByRole("link", { name: /차단한 사람.*SILENT/ });
  const address = (await blocked.locator(".blocked__name").textContent()) ?? "";
  const sheet = await add(page, address, "PUSH");
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(sheet.getByRole("alert")).toContainText("먼저 차단을 해제해 주세요");
  await page.keyboard.press("Escape");
  await blocked.click();
  await expect(page.getByRole("heading", { name: "차단한 사람", level: 1 })).toBeVisible();
});

test("the sheet and the list fit a 320px phone", async ({ page }) => {
  await rules(page, "default", 320);
  await add(page, `${"long-name".repeat(6)}@acme.com`, "INFO");
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide).toBeLessThanOrEqual(320);
});

test("a refusal keeps the entry and says that nothing changed", async ({ page }) => {
  await rules(page, "ruleRefused");
  const sheet = await add(page, "acme.com", "INFO");
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("저장하지 못했어요. 바뀐 건 없어요.");
  await expect(sheet.getByRole("textbox")).toHaveValue("acme.com");
});
