/**
 * Store screenshot set — see playwright.store.config.ts and
 * ../screenshots-plan.md. Each target renders at a pixel size the store
 * accepts (viewport × device scale), light theme, Korean and English. Each set
 * shows sample mail in its own language: the fixtures are Korean, and the
 * English shots ask the mock for its English text (content.ts); a Korean
 * character left on an English shot fails the test.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "../../e2e/helpers";
import { holdSwipe } from "../../e2e/mail-helpers";
import { expectNoKorean, inLanguage } from "./content";

const OUT = process.env.KLORN_STORE_SHOTS_DIR ?? `${process.cwd()}/test-results/store-shots`;

/** viewport (CSS px) × dpr = the uploaded pixel size. */
const TARGETS = [
  // App Store iPhone 6.9" — 1320 × 2868
  { name: "ios-6.9", width: 440, height: 956, dpr: 3, insets: "62,0,34,0" },
  // App Store iPad 13" — 2064 × 2752
  { name: "ipad-13", width: 1032, height: 1376, dpr: 2, insets: "24,0,20,0" },
  // Play phone — 1080 × 1920 (9:16)
  { name: "play-phone", width: 360, height: 640, dpr: 3, insets: "24,0,16,0" },
  // Play 7" tablet — 1920 × 1080 (16:9, rail layout)
  { name: "play-tablet-7", width: 960, height: 540, dpr: 2, insets: "24,0,16,0" },
  // Play 10" tablet — 2560 × 1440 (16:9, sidebar layout)
  { name: "play-tablet-10", width: 1280, height: 720, dpr: 2, insets: "24,0,16,0" },
] as const;

const LOCALES = [
  {
    tag: "ko-KR",
    short: "ko",
    edit: "고쳐 쓰기",
    review: "검토",
    confirm: "보내기 전에 확인",
    swipe: "김도윤",
  },
  {
    tag: "en-US",
    short: "en",
    edit: "Edit",
    review: "Review",
    confirm: "Review before sending",
    swipe: "Doyun Kim",
  },
] as const;

type Locale = (typeof LOCALES)[number];

const SCREENS: {
  name: string;
  path: string;
  act?: (page: Page, l: Locale) => Promise<void>;
  /** Screenshot while this is still running (a held swipe), then release. */
  hold?: (page: Page, l: Locale) => Promise<() => Promise<void>>;
}[] = [
  { name: "01-today", path: "/today" },
  { name: "02-mail", path: "/mail" },
  { name: "03-reader", path: "/mail/email-att-push-1" },
  {
    name: "04-confirm-send",
    path: "/mail/email-att-push-1",
    act: async (page, l) => {
      await page.getByRole("button", { name: l.edit }).click();
      await page.getByRole("button", { name: l.review, exact: true }).click();
      await expect(page.getByRole("dialog", { name: l.confirm })).toBeVisible();
    },
  },
  { name: "05-calendar", path: "/calendar" },
  { name: "06-approvals", path: "/assistant/approvals" },
  { name: "07-push-priming", path: "/today?priming=1" },
  {
    name: "08-swipe-done",
    path: "/mail",
    hold: (page, l) => holdSwipe(page, page.getByRole("link", { name: l.swipe }).first(), 96),
  },
];

for (const target of TARGETS) {
  for (const locale of LOCALES) {
    test.describe(`${target.name} · ${locale.short}`, () => {
      test.use({
        viewport: { width: target.width, height: target.height },
        deviceScaleFactor: target.dpr,
        locale: locale.tag,
      });
      for (const screen of SCREENS) {
        test(screen.name, async ({ page }) => {
          await openApp(page, inLanguage(screen.path, locale.short), {
            theme: "light",
            insets: target.insets,
          });
          await settle(page);
          if (screen.act) {
            await screen.act(page, locale);
            await settle(page);
          }
          const release = screen.hold ? await screen.hold(page, locale) : null;
          await page.waitForTimeout(250);
          if (locale.short === "en") await expectNoKorean(page);
          await page.screenshot({
            path: `${OUT}/${target.name}/${locale.short}/${screen.name}.png`,
          });
          await release?.();
        });
      }
    });
  }
}
