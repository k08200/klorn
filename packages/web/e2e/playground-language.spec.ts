import { expect, type Page, test } from "@playwright/test";
import { SAMPLES } from "../src/app/playground/samples";
import en from "../src/lib/locales/en";
import ko from "../src/lib/locales/ko";
import zh from "../src/lib/locales/zh";
import { openPlayground } from "./support/playground";

/**
 * The signed-out playground's language: from the website's link, or picked on
 * the page. Run it like e2e/playground-key-free.spec.ts.
 */

const title = (page: Page, table: Record<string, string>) =>
  page.getByRole("heading", { level: 1, name: table["playground.title"] });
const picker = (page: Page) => page.locator("header select");
const stored = (page: Page) => page.evaluate(() => localStorage.getItem("klorn-profile"));

test.describe("playground: language for a signed-out visitor", () => {
  for (const [language, table, htmlLang] of [
    ["ko", ko, "ko"],
    ["zh", zh, "zh-Hans"],
  ] as const) {
    test(`a ${language} link opens the page in ${language} and stores nothing`, async ({
      page,
    }) => {
      await openPlayground(page, `?lang=${language}&lp=%2F${language}%2Fpricing%2F`);
      await expect(title(page, table)).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", htmlLang);
      await expect(picker(page)).toHaveValue(language);
      expect(await stored(page)).toBeNull();
    });
  }

  test("an unknown language in the link reads as English", async ({ page }) => {
    await openPlayground(page, "?lang=ja");
    await expect(picker(page)).toHaveValue("en");
    await expect(title(page, en)).toBeVisible();
  });

  test("a language already picked wins over the link", async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem("klorn-profile", JSON.stringify({ language: "zh" })),
    );
    await openPlayground(page, "?lang=ko");
    await expect(title(page, zh)).toBeVisible();
    await expect(picker(page)).toHaveValue("zh");
  });

  test("the link's language ends with the playground", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPlayground(page, "?lang=ko");
    await page.getByRole("link", { name: ko["playground.nav.login"], exact: true }).click();
    await page.waitForURL(/\/login/);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });

  test("the choice works by keyboard and is kept over the link after a reload", async ({
    page,
  }) => {
    await openPlayground(page, "?lang=ko");
    await expect(title(page, ko)).toBeVisible();
    await page.getByRole("combobox", { name: ko["settings.language"] }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(title(page, zh)).toBeVisible();
    await page.reload();
    await expect(title(page, zh)).toBeVisible();
    expect(await stored(page)).toBe('{"language":"zh"}');
  });

  test("on a phone the choice is 44px tall and the page does not scroll sideways", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const language of ["en", "ko", "zh"]) {
      await openPlayground(page, `?lang=${language}`);
      await expect(picker(page)).toHaveValue(language);
      const box = await picker(page).boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
      const header = await page.locator("header").boundingBox();
      expect(header?.height, `${language} header stays on one line`).toBeLessThan(80);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
    }
  });

  test("an untouched sample follows the page's language", async ({ page }) => {
    await openPlayground(page, "?lang=ko");
    const subject = page.getByRole("main").locator("input").nth(1);
    await expect(subject).toHaveValue(SAMPLES.ko[0].subject);
    await page.getByRole("button", { name: ko["playground.samples.receipt"], exact: true }).click();
    await expect(subject).toHaveValue(SAMPLES.ko[2].subject);
    await picker(page).selectOption("zh");
    await expect(subject).toHaveValue(SAMPLES.zh[2].subject);
  });

  test("a visitor's own text is kept when the language changes", async ({ page }) => {
    await openPlayground(page, "?lang=ko");
    const subject = page.getByRole("main").locator("input").nth(1);
    await expect(subject).toHaveValue(SAMPLES.ko[0].subject);
    await subject.fill("내가 쓴 제목");
    await picker(page).selectOption("zh");
    await expect(title(page, zh)).toBeVisible();
    await expect(subject).toHaveValue("내가 쓴 제목");
    await expect(page.getByRole("main").locator("textarea")).toHaveValue(SAMPLES.ko[0].body);
  });
});
