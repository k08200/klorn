/**
 * Small layout rules that broke once: a link's touch target, a choice cut on a
 * narrow phone, a focus ring cut by the sheet, a long address cut with no "…".
 */
import { expect, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

for (const locale of ["ko-KR", "en-US", "de-DE"]) {
  test.describe(locale, () => {
    test.use({ locale, viewport: { width: 360, height: 780 } });

    test("Terms and Privacy are 44px targets that take no tap from each other", async ({
      page,
    }) => {
      await openApp(page, "/today", { scenario: "signedOut" });
      const links = page.locator(".welcome__legal a");
      await expect(links).toHaveCount(2);
      await links.last().scrollIntoViewIfNeeded();
      for (const link of await links.all()) {
        const [height, own] = await link.evaluate((a) => {
          const box = a.getClientRects()[0];
          if (!box) return [0, false] as const;
          const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return [box.height, at === a] as const;
        });
        expect(height).toBeGreaterThanOrEqual(44);
        expect(own).toBe(true);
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
