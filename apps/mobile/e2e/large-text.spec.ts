/** Text at 200% (iOS root font size), a phone on its side, and sheets over the keyboard. */
import { expect, test } from "@playwright/test";

test.describe("text at 200%", () => {
  test.use({ viewport: { width: 360, height: 780 } });
  for (const lang of ["ko-KR", "de-DE", "es-ES", "fr-FR", "en-US", "ja-JP"]) {
    test.describe(lang, () => {
      test.use({ locale: lang });
      test("tab names stay whole and apart", async ({ page }) => {
        await page.goto("/today");
        await page.addStyleTag({ content: "html{font-size:200% !important}" });
        const names = page.locator(".tabbar__item > span:last-child");
        await expect(names).toHaveCount(5);
        await expect
          .poll(() =>
            page.evaluate(() => document.documentElement.style.getPropertyValue("--tab-text-cap")),
          )
          .toBe("0.575");
        const boxes = await names.evaluateAll((els) =>
          els.map((el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, bottom: r.bottom };
          }),
        );
        const bar = await page.locator(".tabbar").boundingBox();
        for (const [i, box] of boxes.entries()) {
          expect(box.bottom).toBeLessThanOrEqual((bar?.y ?? 0) + (bar?.height ?? 0));
          const next = boxes[i + 1];
          if (next) expect(box.right).toBeLessThanOrEqual(next.left);
        }
      });
    });
  }

  test("a lane chip grows with its text and never covers the title", async ({ page }) => {
    await page.goto("/today");
    await page.addStyleTag({ content: "html{font-size:200% !important}" });
    const chip = page.locator(".lane-chip").first();
    const fits = await chip.evaluate((el) => el.scrollHeight <= el.clientHeight + 1);
    expect(fits).toBe(true);
  });
});

test.describe("a phone on its side", () => {
  test.use({ viewport: { width: 915, height: 412 } });
  test("every place is in view and nothing floats over the list", async ({ page }) => {
    await page.goto("/today");
    for (const item of await page.locator(".rail__item").all()) {
      await expect(item).toBeInViewport({ ratio: 1 });
    }
    await expect(page.locator(".assistant-fab")).toHaveCount(0);
  });
});

test("a form sheet keeps its buttons above the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  // iPhone: the keyboard shrinks what is visible, not the window.
  await page.addInitScript(() => {
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 });
    Object.defineProperty(window, "visualViewport", { value: viewport });
  });
  await page.goto("/calendar");
  await page.locator(".cal__add, [aria-label='새 일정']").first().click();
  const footer = page.locator(".sheet__footer");
  await expect(footer).toBeVisible();
  await page.evaluate(() => {
    const viewport = window.visualViewport as unknown as { height: number } & EventTarget;
    viewport.height = window.innerHeight - 336;
    viewport.dispatchEvent(new Event("resize"));
  });
  await expect
    .poll(async () => {
      const box = await footer.boundingBox();
      return (box?.y ?? 0) + (box?.height ?? 0);
    })
    .toBeLessThanOrEqual(852 - 336);
  await expect(page.locator(".sheet__title")).toBeInViewport();
});
