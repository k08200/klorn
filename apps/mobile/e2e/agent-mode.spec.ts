/** Settings → Assistant permissions (VITE_AGENT_MODE): PATCH /api/automations. */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function open(page: Page, scenario?: string, width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, "/settings", { insets: "47,0,34,0", scenario });
  await settle(page);
  await page.getByRole("link", { name: "비서 권한" }).click();
  await expect(page.getByRole("heading", { name: "비서 권한", level: 1 })).toBeVisible();
}

const mode = (page: Page, name: string) =>
  page.getByRole("radio", { name: new RegExp(`^${name}`) });
const saved = (page: Page) =>
  page.evaluate(() => {
    const { notifications } = (
      window as unknown as {
        __klornHubMock: { notifications: { autonomousAgent: boolean; agentMode: string } };
      }
    ).__klornHubMock;
    return [notifications.autonomousAgent, notifications.agentMode];
  });

test("Auto is saved only after the question; the others at once", async ({ page }) => {
  await open(page);
  await expect(mode(page, "먼저 물어보기")).toBeChecked();
  await mode(page, "작은 일은 알아서").click();
  const sheet = page.getByRole("dialog", { name: "작은 일을 알아서 하게 할까요?" });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(mode(page, "먼저 물어보기")).toBeChecked();
  expect(await saved(page)).toEqual([true, "SUGGEST"]);

  await mode(page, "작은 일은 알아서").click();
  await sheet.getByRole("button", { name: "작은 일 허용" }).click();
  await expect(mode(page, "작은 일은 알아서")).toBeChecked();
  expect(await saved(page)).toEqual([true, "AUTO"]);

  await mode(page, "조용히 준비만").click();
  await expect(mode(page, "조용히 준비만")).toBeChecked();
  expect(await saved(page)).toEqual([true, "SHADOW"]);
});

test("switching it off hides the choice and keeps it for next time", async ({ page }) => {
  await open(page);
  const toggle = page.getByRole("switch", { name: /백그라운드에서 일하기/ });
  await toggle.click();
  await expect(page.getByRole("radio")).toHaveCount(0);
  expect(await saved(page)).toEqual([false, "SUGGEST"]);
  await toggle.click();
  await expect(mode(page, "먼저 물어보기")).toBeChecked();
});

test("a lost answer says it is unknown and shows what the server has", async ({ page }) => {
  await open(page, "agentLost");
  await mode(page, "조용히 준비만").click();
  await expect(page.getByText(/저장됐는지 알 수 없어요/)).toBeVisible();
  await expect(mode(page, "조용히 준비만")).toBeChecked();
});

test("it fits a 320px phone", async ({ page }) => {
  await open(page, undefined, 320);
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(wide).toBe(false);
  for (const row of await page.locator(".set-agent__mode").all()) {
    expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
});

test("coming back shows a change made elsewhere a moment ago", async ({ page }) => {
  await open(page);
  await expect(mode(page, "먼저 물어보기")).toBeChecked();
  await page.evaluate(() => {
    const mock = window as unknown as { __klornHubMock: { notifications: { agentMode: string } } };
    mock.__klornHubMock.notifications.agentMode = "AUTO";
  });
  await page.getByRole("link", { name: "설정" }).first().click();
  await page.getByRole("link", { name: "비서 권한" }).click();
  await expect(mode(page, "작은 일은 알아서")).toBeChecked();
});
