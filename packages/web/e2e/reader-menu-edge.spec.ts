import type { Locator, Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  type Lang,
  listMail,
  mailbox,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The reader's More menu beside the mail list. The action row fits on one line
 * there; with longer words it can wrap, and More is then the first button of the
 * second line: a menu lined up with its right side opened under the list, where
 * nothing in it could be clicked. Every API call is mocked.
 */

const MAIL = {
  ...listMail("e-1", "Your receipt", { isRead: false }),
  threadId: null,
  cc: null,
  body: "Thanks for your order.",
  renderHtml: null,
  unsubscribe: null,
  attachments: [],
};

/** The shell and mail everyone has in production: with their shortcut hints. */
const USER = { ...signedInUser(FLAGS_ON), shellV3: true, mailV3: true };

const NAMES: Record<Lang, { row: string; more: string }> = {
  en: { row: "Mail actions", more: "More" },
  ko: { row: "메일 작업", more: "더 보기" },
  zh: { row: "邮件操作", more: "更多" },
};

/** More starts the action row's second line. */
async function isWrapped(row: Locator, more: Locator): Promise<boolean> {
  const [rowBox, moreBox] = [await row.boundingBox(), await more.boundingBox()];
  if (!rowBox || !moreBox) throw new Error("no action row");
  return moreBox.y > rowBox.y + 20 && moreBox.x < rowBox.x + 20;
}

async function openMore(page: Page, lang: Lang) {
  const box = mailbox([listMail("e-1", "Your receipt")], (call) => {
    if (call.path === "/api/auth/me") return { body: { user: USER } };
    if (call.path === "/api/email/e-1" && call.method === "GET") return { body: MAIL };
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    if (call.path === "/api/email/e-1/reader-context") {
      const context = {
        tier: "INFO",
        tierReason: null,
        linkedInboxAccountId: null,
        firstContact: false,
        repliedCount: null,
        senderLabel: null,
        newerId: null,
        olderId: null,
      };
      return { body: context };
    }
    return undefined;
  });
  const api = await signIn(page, { flags: FLAGS_ON, lang, handler: box.handler });
  await page.goto("/email/e-1?markRead=false");
  const row = page.getByRole("toolbar", { name: NAMES[lang].row });
  const more = row.getByRole("button", { name: NAMES[lang].more, exact: true });
  await expect(more).toBeVisible();
  expect(await isWrapped(row, more), "one line beside the list").toBe(false);
  // Longer words, or a larger font: less room for the same buttons.
  for (let width = 520; !(await isWrapped(row, more)); width -= 20) {
    if (width < 120) throw new Error("the action row never wrapped");
    await row.evaluate((el, px) => {
      el.style.maxWidth = `${px}px`;
    }, width);
  }
  await more.click();
  const menu = page.getByRole("menu", { name: NAMES[lang].more });
  await expect(menu).toBeVisible();
  return { api, menu };
}

for (const lang of ["en", "ko", "zh"] as const) {
  test(`More opens inside the reader when its button wrapped (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { api, menu } = await openMore(page, lang);
    await shot(page, `reader-more-1280-${lang}`);

    // Every entry is what a pointer hits, over its whole width.
    const covered = await menu.evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>('[role^="menuitem"]')].flatMap((item) => {
        item.scrollIntoView({ block: "nearest" });
        const box = item.getBoundingClientRect();
        const y = box.top + box.height / 2;
        const hit = [box.left + 4, box.left + box.width / 2, box.right - 4].every((x) =>
          item.contains(document.elementFromPoint(x, y)),
        );
        return hit ? [] : [item.textContent];
      }),
    );
    expect(covered, "entries under something else").toEqual([]);

    await menu.getByRole("menuitem").first().click({ timeout: 5_000 });
    await expect(menu).toBeHidden();
    await expect
      .poll(() => api.calls.filter((call) => call.method !== "GET").length)
      .toBeGreaterThan(0);
  });
}
