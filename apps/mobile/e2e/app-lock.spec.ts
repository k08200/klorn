/**
 * Stage 3: the app lock (Face ID / Touch ID / fingerprint, or the device
 * passcode). A browser has no biometry, so these drive the module's test
 * double — window.__klornBiometry, set before the app boots — the same way
 * the native plugin answers.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

type Answer = "ok" | "cancel" | "failed";

interface Double {
  available: boolean;
  method?: string;
  answer: Answer;
  prompts?: number;
}

async function withBiometry(page: Page, double: Double) {
  await page.addInitScript((d) => {
    (window as unknown as { __klornBiometry: unknown }).__klornBiometry = { ...d };
  }, double);
}

async function phone(page: Page, path: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, path, { insets: "47,0,34,0" });
}

const lockDialog = (page: Page) => page.getByRole("dialog", { name: "Klorn이 잠겨 있어요" });
const prompts = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __klornBiometry: Double }).__klornBiometry.prompts ?? 0,
  );
const answerNext = (page: Page, answer: Answer) =>
  page.evaluate((a) => {
    (window as unknown as { __klornBiometry: Double }).__klornBiometry.answer = a;
  }, answer);

async function setVisible(page: Page, visible: boolean) {
  await page.evaluate((v) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (v ? "visible" : "hidden"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);
}

test("a cold start asks once and opens on success", async ({ page }) => {
  await withBiometry(page, { available: true, method: "faceId", answer: "ok" });
  await phone(page, "/");
  await settle(page);
  await expect(lockDialog(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  expect(await prompts(page)).toBe(1);
});

test("a cancelled prompt keeps the lock, and the button asks again", async ({ page }) => {
  await withBiometry(page, { available: true, method: "faceId", answer: "cancel" });
  await phone(page, "/");
  const dialog = lockDialog(page);
  await expect(dialog).toBeVisible();
  const unlock = dialog.getByRole("button", { name: "잠금 해제 · Face ID" });
  await expect(unlock).toBeVisible();
  // The app underneath is out of reach while locked.
  await expect(page.locator(".app-lock-content")).toHaveAttribute("inert", "");
  // A cancel is not an error.
  await expect(dialog.getByRole("status")).toHaveText("");

  await answerNext(page, "failed");
  await unlock.click();
  await expect(dialog.getByRole("status")).toHaveText(/본인 확인을 하지 못했어요/);
  await expect(unlock).toBeFocused();

  await answerNext(page, "ok");
  await unlock.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".app-lock-content")).not.toHaveAttribute("inert", "");
  expect(await prompts(page)).toBe(3);
});

test("a short trip away only covers the app; a long one locks it again", async ({ page }) => {
  await withBiometry(page, { available: true, answer: "ok" });
  await phone(page, "/");
  await settle(page);
  expect(await prompts(page)).toBe(1);

  await setVisible(page, false);
  await expect(page.getByTestId("app-lock-cover")).toBeAttached();
  await page.clock.fastForward(30_000);
  await setVisible(page, true);
  await expect(page.getByTestId("app-lock-cover")).toHaveCount(0);
  await expect(lockDialog(page)).toHaveCount(0);
  expect(await prompts(page)).toBe(1);

  await answerNext(page, "cancel");
  await setVisible(page, false);
  await page.clock.fastForward(61_000);
  await setVisible(page, true);
  await expect(lockDialog(page)).toBeVisible();
  expect(await prompts(page)).toBe(2);
});

test("with a sheet open the lock can still be opened, and the sheet is as it was", async ({
  page,
}) => {
  await withBiometry(page, { available: true, method: "faceId", answer: "ok" });
  await phone(page, "/mail");
  await settle(page);
  await page.getByRole("button", { name: "새 메일 쓰기" }).click();
  await expect(page.getByRole("dialog", { name: "새 메일" })).toBeVisible();
  await answerNext(page, "cancel");
  await setVisible(page, false);
  await page.clock.fastForward(61_000);
  await setVisible(page, true);
  await expect(lockDialog(page)).toBeVisible();
  await expect(page.locator(".sheet")).toHaveAttribute("inert", "");
  await answerNext(page, "ok");
  await lockDialog(page).getByRole("button", { name: "잠금 해제 · Face ID" }).click();
  await expect(lockDialog(page)).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "새 메일" })).toBeVisible();
  await expect(page.locator(".sheet")).not.toHaveAttribute("inert", "");
});

test("Settings turns the lock off only after unlocking, and it stays off", async ({ page }) => {
  await withBiometry(page, { available: true, method: "faceId", answer: "ok" });
  await phone(page, "/settings");
  await settle(page);
  const toggle = page.getByRole("switch", { name: /앱 잠금/ });
  await expect(toggle).toBeChecked();
  await expect(page.getByText("Klorn을 열 때 본인 확인 · Face ID")).toBeVisible();

  // Refusing the prompt leaves it on.
  await answerNext(page, "cancel");
  await toggle.click();
  await expect(toggle).toBeChecked();

  await answerNext(page, "ok");
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(await prompts(page)).toBe(3);

  // Off survives a restart: no prompt, no lock.
  await page.reload();
  await settle(page);
  await expect(lockDialog(page)).toHaveCount(0);
  expect(await prompts(page)).toBe(0);
  await expect(page.getByRole("switch", { name: /앱 잠금/ })).not.toBeChecked();

  // Turning it back on needs no prompt.
  await page.getByRole("switch", { name: /앱 잠금/ }).click();
  await expect(page.getByRole("switch", { name: /앱 잠금/ })).toBeChecked();
  expect(await prompts(page)).toBe(0);
});

test("a device that cannot lock shows no lock and no setting", async ({ page }) => {
  await withBiometry(page, { available: false, answer: "ok" });
  await phone(page, "/settings");
  await settle(page);
  await expect(lockDialog(page)).toHaveCount(0);
  await expect(page.getByRole("switch", { name: /앱 잠금/ })).toHaveCount(0);
  expect(await prompts(page)).toBe(0);
});
