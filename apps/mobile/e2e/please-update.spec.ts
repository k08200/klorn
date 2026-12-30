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

/** What a finger at the middle of the element would hit is the element itself. */
async function reachable(target: ReturnType<Page["getByRole"]>) {
  return target.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
}

test("over an open sheet the screen works, and the sheet cannot be reached", async ({ page }) => {
  await openApp(page, "/mail");
  await settle(page);
  await page.getByRole("button", { name: "새 메일 쓰기" }).click();
  const composer = page.locator(".sheet");
  await expect(page.getByRole("dialog", { name: "새 메일" })).toBeVisible();
  await page.clock.fastForward("01:05:00");
  await comeBack(page, "tooOld");
  await expect(screen(page)).toBeVisible();

  await expect(composer).toHaveAttribute("inert", "");
  expect(await reachable(screen(page).getByRole("link"))).toBe(true);
  await screen(page).getByRole("link").focus();
  await expect(screen(page).getByRole("link")).toBeFocused();
  // Escape does not close the hidden sheet either.
  await page.keyboard.press("Escape");

  await comeBack(page, "default");
  await expect(screen(page)).toHaveCount(0);
  await expect(composer).not.toHaveAttribute("inert", "");
  await expect(page.getByRole("dialog", { name: "새 메일" })).toBeVisible();
});

test("signing out works there, and the screen stays", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openApp(page, "/", { scenario: "tooOld" });
  const signOut = screen(page).getByRole("button", { name: "로그아웃" });
  expect((await signOut.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await signOut.click();
  await expect(signOut).toHaveCount(0);
  await expect(page.locator(".welcome")).toBeAttached();
  await expect(screen(page)).toBeVisible();
});

test("it says that the browser still works, and opens it", async ({ page }) => {
  await page.addInitScript(() => {
    window.open = (url) => {
      (window as unknown as { __opened: unknown }).__opened = url;
      return null;
    };
  });
  await openApp(page, "/", { scenario: "tooOld" });
  await expect(screen(page)).toContainText("브라우저에서는 계속 쓸 수 있어요");
  await screen(page).getByRole("button", { name: "브라우저에서 Klorn 열기" }).click();
  expect(await page.evaluate(() => (window as unknown as { __opened: unknown }).__opened)).toBe(
    "https://app.klorn.ai/",
  );
});
