/**
 * The store screenshot sizes (store-pack/capture/store-shots.spec.ts), in
 * Korean and in English: words that are longer in English ("October",
 * "11:00 AM") stay whole, and the send sheet shows the message it asks about.
 */
import { expect, type Locator, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

const SIZES = [
  { width: 440, height: 956, insets: "62,0,34,0" },
  { width: 1032, height: 1376, insets: "24,0,20,0" },
  { width: 360, height: 640, insets: "24,0,16,0" },
  { width: 960, height: 540, insets: "24,0,16,0" },
  { width: 1280, height: 720, insets: "24,0,16,0" },
];

const LANGUAGES = [
  { locale: "ko-KR", month: "10월", team: "팀 빈 시간", edit: "고쳐 쓰기", review: "검토" },
  { locale: "en-US", month: "October", team: "Team free time", edit: "Edit", review: "Review" },
];

/** How many lines `text` takes inside `within`, and whether it stays inside it. */
function fit(within: Locator, text: string) {
  return within.evaluate((el, wanted) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walk.nextNode();
    while (node && node.textContent !== wanted) node = walk.nextNode();
    if (!node) return `no text "${wanted}"`;
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    const box = el.getBoundingClientRect();
    const inner = range.getBoundingClientRect();
    const inside = inner.left >= box.left && inner.right <= box.right;
    return { lines, inside };
  }, text);
}

for (const { width, height, insets } of SIZES) {
  for (const l of LANGUAGES) {
    test.describe(`${width}x${height} ${l.locale}`, () => {
      test.use({ viewport: { width, height }, locale: l.locale });

      test("calendar header: the month and the team button are on one line each", async ({
        page,
      }) => {
        await openApp(page, "/calendar", { insets });
        await settle(page);
        const whole = { lines: 1, inside: true };
        expect(await fit(page.locator(".cal-head__month"), l.month)).toEqual(whole);
        expect(await fit(page.locator(".team-pill"), l.team)).toEqual(whole);
      });

      test("next event: the clock and the countdown fit their chip", async ({ page }) => {
        await openApp(page, "/today", { insets });
        await settle(page);
        const chip = page.locator(".next-event__tile");
        for (const part of [".next-event__time", ".next-event__rel"]) {
          const text = (await chip.locator(part).textContent()) ?? "";
          expect(await fit(chip, text)).toEqual({ lines: 1, inside: true });
        }
      });

      test("send sheet: the message shows without scrolling", async ({ page }) => {
        await openApp(page, "/mail/email-att-push-1", { insets });
        await settle(page);
        await page.getByRole("button", { name: l.edit }).click();
        await page.getByRole("button", { name: l.review, exact: true }).click();
        await settle(page);
        await expect(page.locator(".send-review__body")).toBeInViewport({ ratio: 1 });
      });
    });
  }
}
