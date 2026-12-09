import type { Locator, Page } from "@playwright/test";
import en from "../src/lib/locales/en";
import ko from "../src/lib/locales/ko";
import zh from "../src/lib/locales/zh";
import {
  DESKTOP,
  expect,
  expectTheme,
  FLAGS_ON,
  HASH,
  type Handler,
  horizontalOverflow,
  type Lang,
  listMail,
  lowestContrast,
  MINUTE,
  mailbox,
  PHONE,
  rawKeys,
  settle,
  shot,
  signIn,
  type Theme,
  test,
} from "./support/mail-cleanup";

/**
 * Every clean-up sheet in light and dark, in English, Korean and Chinese, on a
 * phone and a desktop (docs/design/mail-cleanup-actions.md PR3-PR5), every API
 * call mocked: no raw i18n key, nothing wider than the screen, the theme the
 * page really loaded, and text at WCAG AA contrast (4.5:1) as painted.
 *
 * Runs locally with Chromium; CI runs it only once the web e2e workflow exists.
 */

const STRINGS: Record<Lang, Record<string, string>> = { en, ko, zh };

function tr(lang: Lang, key: string, vars: Record<string, string> = {}): string {
  const text = STRINGS[lang][key];
  if (text === undefined) throw new Error(`no ${lang} string ${key}`);
  return Object.entries(vars).reduce(
    (out, [name, value]) => out.replaceAll(`{${name}}`, value),
    text,
  );
}

const ROWS = [listMail("e-1", "Your receipt", { unsubscribable: true })];
const iso = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();

const routes: Handler = (call) => {
  const side = (value: string, count: number) => ({
    value,
    count,
    truncated: false,
    blockId: null,
  });
  if (call.path === "/api/email/senders/blocks/preview") {
    const data = { sender: side("news@shop.example", 3), domain: side("shop.example", 7) };
    return { body: { success: true, data } };
  }
  if (call.path === "/api/email/senders/unsubscribe/preview") {
    const data = {
      emailId: "e-1",
      sender: "news@shop.example",
      displayName: "Weekly Digest",
      linkedInboxAccountId: "inbox-2",
      accountLabel: "work@example.com",
      method: "one-click",
      mailtoRecipient: "unsubscribe@lists.example",
      linkHost: "shop.example",
      archivable: 5,
      archiveTooMany: false,
    };
    return { body: { success: true, data } };
  }
  if (call.path === "/api/email/actions/plan") {
    const data = {
      planId: "plan-1",
      action: "archive",
      count: 12,
      idsHash: HASH,
      expiresAt: iso(15),
      topSenders: [{ address: "news@shop.example", count: 12 }],
      sample: [
        {
          id: "e-9",
          from: "Weekly Digest <news@shop.example>",
          subject: "Old newsletter",
          receivedAt: iso(-60 * 24 * 40),
        },
      ],
    };
    return { body: { success: true, data } };
  }
  if (call.path === "/api/email/actions" && call.method === "GET") {
    const batch = {
      id: "b-10",
      action: "trash",
      source: "UI",
      status: "DONE",
      requested: 3,
      succeeded: 3,
      failed: 0,
      undoFailed: 0,
      undoExpiresAt: iso(60 * 24 * 30),
      undoneAt: null,
      createdAt: iso(-5),
    };
    return { body: { success: true, data: { batches: [batch] } } };
  }
  if (call.path.startsWith("/api/email/actions/plans/"))
    return { body: { success: true, data: {} } };
  return undefined;
};

interface Pass {
  lang: Lang;
  theme: Theme;
  phone: boolean;
}

const PASSES: Pass[] = [
  { lang: "en", theme: "light", phone: true },
  { lang: "en", theme: "dark", phone: true },
  { lang: "ko", theme: "light", phone: true },
  { lang: "ko", theme: "dark", phone: true },
  { lang: "zh", theme: "light", phone: true },
  { lang: "en", theme: "dark", phone: false },
  { lang: "ko", theme: "light", phone: false },
  { lang: "zh", theme: "dark", phone: false },
];

/** No raw key, no sideways scroll, AA text, and a screenshot. */
async function check(page: Page, root: Locator, name: string) {
  await expect(root).toBeVisible();
  await settle(page);
  expect(await rawKeys(root), `${name}: raw keys`).toEqual([]);
  expect(await horizontalOverflow(page), `${name}: overflow`).toBeLessThanOrEqual(0);
  const worst = await lowestContrast(root);
  expect(worst.ratio, `${name}: lowest contrast "${worst.text}"`).toBeGreaterThanOrEqual(4.5);
  await shot(page, name);
}

async function closeWithEscape(page: Page, dialog: Locator) {
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

test.use({ timezoneId: "Asia/Seoul" });
test.describe.configure({ timeout: 120_000 });

for (const pass of PASSES) {
  const { lang, theme, phone } = pass;
  const label = `${phone ? "phone" : "desktop"}-${lang}-${theme}`;

  test.describe(label, () => {
    test.use({ viewport: phone ? PHONE : DESKTOP, hasTouch: phone, isMobile: phone });

    test("list, row actions, block, unsubscribe, lane clean-up and Recently cleaned", async ({
      page,
    }) => {
      const t = (key: string, vars?: Record<string, string>) => tr(lang, key, vars);
      const box = mailbox(ROWS, routes);
      await signIn(page, { flags: FLAGS_ON, lang, theme, handler: box.handler });
      await page.goto("/email");
      await expect(page.getByTestId("mail-row").first()).toBeVisible();
      await expectTheme(page, theme);
      await check(page, page.locator("main"), `${label}-list`);

      const openEntry = async (entry: string) => {
        if (phone) {
          await page
            .getByRole("button", { name: t("mailV2.row.moreFor", { subject: "Your receipt" }) })
            .click();
          const sheet = page.getByRole("dialog");
          await check(page, sheet, `${label}-row-sheet`);
          await sheet.getByRole("button", { name: t(entry) }).click();
        } else {
          const row = page.getByTestId("mail-row").first();
          await row.hover();
          await row.getByRole("button", { name: t("mailClean.rowMenu") }).click();
          const menu = page.getByRole("menu", { name: t("mailClean.rowMenu") });
          await check(page, menu, `${label}-row-menu`);
          await menu.getByRole("menuitem", { name: t(entry) }).click();
        }
      };

      await openEntry("mailClean.entry.blockSender");
      const block = page.getByRole("dialog", { name: t("senderBlock.sheet.title") });
      await expect(block.getByRole("radio").first()).toBeVisible();
      await check(page, block, `${label}-block-sheet`);
      await closeWithEscape(page, block);

      await openEntry("mailClean.entry.unsubscribe");
      const unsubscribe = page.getByRole("dialog", {
        name: t("senderUnsubscribe.title", { sender: "Weekly Digest" }),
      });
      await expect(unsubscribe.getByRole("switch").first()).toBeVisible();
      await check(page, unsubscribe, `${label}-unsubscribe-sheet`);
      await closeWithEscape(page, unsubscribe);

      await page.getByRole("button", { name: t("mailClean.laneAction") }).click();
      const lane = page.getByRole("dialog");
      await check(page, lane, `${label}-lane-sheet`);
      await lane.getByRole("button", { name: t("mailClean.reviewAction") }).click();
      await expect(lane.getByText(t("mailClean.review.archive", { count: "12" }))).toBeVisible();
      await check(page, lane, `${label}-lane-review`);
      await closeWithEscape(page, lane);

      await page.getByRole("button", { name: t("mailV2.more.label"), exact: true }).click();
      await page.getByRole("menuitem", { name: t("mailClean.recent.title") }).click();
      const recent = page.getByRole("dialog", { name: t("mailClean.recent.title") });
      await expect(
        recent.getByRole("button", { name: new RegExp(t("mailClean.recent.restore")) }),
      ).toBeVisible();
      await check(page, recent, `${label}-recently-cleaned`);
      await closeWithEscape(page, recent);
    });
  });
}
