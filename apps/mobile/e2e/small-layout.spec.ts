/**
 * Small layout rules that broke once: a link's touch target, a choice cut on a
 * narrow phone, a focus ring cut by the sheet, a long address cut with no "…".
 */
import { expect, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

for (const [locale, width] of [
  ["ko-KR", 360],
  ["en-US", 360],
  ["en-US", 320],
  ["de-DE", 320],
] as const) {
  test.describe(`${locale} ${width}`, () => {
    test.use({ locale, viewport: { width, height: 780 } });

    test("Terms and Privacy are 44px targets, and neither covers the other's words", async ({
      page,
    }) => {
      await openApp(page, "/today", { scenario: "signedOut" });
      const links = page.locator(".welcome__legal a");
      await expect(links).toHaveCount(2);
      await links.last().scrollIntoViewIfNeeded();
      for (const link of await links.all()) {
        const [height, taken] = await link.evaluate((a) => {
          const words = document.createRange();
          words.selectNodeContents(a);
          const stolen: string[] = [];
          for (const box of words.getClientRects()) {
            for (let x = box.left + 1; x < box.right; x += 6) {
              for (const y of [box.top + 1, box.top + box.height / 2, box.bottom - 1]) {
                const at = document.elementFromPoint(x, y);
                if (!at || !a.contains(at))
                  stolen.push(`${Math.round(x)},${Math.round(y)} ${at?.textContent}`);
              }
            }
          }
          return [a.getClientRects()[0]?.height ?? 0, stolen] as const;
        });
        expect(height).toBeGreaterThanOrEqual(44);
        expect(taken).toEqual([]);
      }
    });

    test("the language choice is whole and its label stays on one line", async ({ page }) => {
      await openApp(page, "/settings");
      await settle(page);
      const select = page.locator(".set-row__select").first();
      const [width, natural] = await select.evaluate((el) => {
        const free = el.cloneNode(true) as HTMLElement;
        free.style.cssText = "position:absolute;max-width:none;width:max-content";
        el.parentElement?.append(free);
        const size = free.offsetWidth;
        free.remove();
        return [(el as HTMLElement).offsetWidth, size] as const;
      });
      expect(width).toBeGreaterThanOrEqual(natural);
      const label = page.locator(".set-row__control:has(> .set-row__select) .set-row__label");
      expect((await label.first().boundingBox())?.height).toBeLessThan(30);
    });
  });
}

test("a field's focus ring stays inside the sheet, and a long address ends in …", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/calendar");
  await settle(page);
  await page.getByRole("button", { name: "새 일정" }).first().click();
  const title = page.getByRole("dialog").locator(".form-field input").first();
  await title.focus();
  await expect(title).toHaveCSS("outline-offset", "-2px");
  await openApp(page, "/mail/email-contract");
  await settle(page);
  await page.getByRole("button", { name: "답장", exact: true }).first().click();
  await expect(page.locator(".composer__input").first()).toHaveCSS("text-overflow", "ellipsis");
});
