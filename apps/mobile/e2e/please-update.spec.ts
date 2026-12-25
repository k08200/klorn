/** The "please update" screen (GET /api/mobile/update). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

const screen = (page: Page) => page.getByRole("dialog", { name: "Klorn을 업데이트해 주세요" });

/** The app comes back to the front, and the server answers as `scenario` from now on. */
async function comeBack(page: Page, scenario: string) {
  await page.evaluate((s) => {
    history.replaceState(history.state, "", location.pathname);
    sessionStorage.setItem("klorn-mock-scenario", s);
    document.dispatchEvent(new Event("visibilitychange"));
  }, scenario);
}

for (const [name, scenario] of [
  ["signed in", "tooOld"],
  ["without a known store page", "tooOldNoStore"],
] as const) {
  test(`too old a version is told to update: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openApp(page, "/", { scenario });
    await expect(screen(page)).toBeVisible();
    await expect(screen(page).getByRole("heading", { level: 1 })).toBeFocused();
    // Nothing underneath can be reached.
    await expect(page.getByRole("button", { name: "메일" })).toHaveCount(0);
    const link = screen(page).getByRole("link", { name: "업데이트하러 가기" });
    if (scenario === "tooOld") {
      await expect(link).toHaveAttribute("href", /^https:\/\/apps\.apple\.com\//);
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    } else {
      await expect(link).toHaveCount(0);
      await expect(screen(page)).toContainText("스토어 앱에서");
    }
  });
}

test("the demand comes and goes on a return to the app, once an hour while there is none", async ({
  page,
}) => {
  await openApp(page, "/mail");
  await settle(page);
  await expect(screen(page)).toHaveCount(0);
  await comeBack(page, "tooOld");
  await page.clock.fastForward("10:00");
  await expect(screen(page)).toHaveCount(0);
  await page.clock.fastForward("55:00");
  await comeBack(page, "tooOld");
  await expect(screen(page)).toBeVisible();
  await comeBack(page, "default");
  await expect(screen(page)).toHaveCount(0);
});

test("no answer blocks nobody", async ({ page }) => {
  await openApp(page, "/", { scenario: "offline" });
  await page.clock.fastForward("00:30");
  await expect(screen(page)).toHaveCount(0);
});
