import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  expectTargets,
  FLAGS_OFF,
  FLAGS_ON,
  type Flags,
  focusVisible,
  horizontalOverflow,
  listMail,
  mailbox,
  PHONE,
  shot,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The v2 reader's clean-up entries with the /me flags on
 * (docs/design/mail-cleanup-actions.md PR3-PR5), every API call mocked: More
 * holds Report spam, Block sender… and Delete (destructive last), Unsubscribe
 * sits in the header beside the sender, the phone bottom bar stays exactly
 * Reply · Later · Done, and one Delete asks nothing (decision 7) and goes
 * through the action service. With the flags off More keeps the lone Delete
 * behind its confirm (DELETE /api/email/:id) and Unsubscribe stays in More.
 *
 * Runs locally with Chromium; CI runs it only once the web e2e workflow exists.
 */

const READER_MAIL = {
  ...listMail("e-1", "Your receipt"),
  threadId: null,
  cc: null,
  body: "Thanks for your order.",
  renderHtml: null,
  unsubscribe: "one-click",
  attachments: [],
};

const PREVIEW = {
  emailId: "e-1",
  sender: "news@shop.example",
  displayName: "Weekly Digest",
  linkedInboxAccountId: null,
  accountLabel: null,
  method: "one-click",
  mailtoRecipient: null,
  linkHost: "shop.example",
  archivable: 2,
  archiveTooMany: false,
};

function side(value: string, count: number) {
  return { value, count, truncated: false, blockId: null };
}

async function openReader(page: Page, flags: Flags) {
  const box = mailbox([listMail("e-1", "Your receipt")], (call) => {
    if (call.path === "/api/email/e-1" && call.method === "GET") return { body: READER_MAIL };
    if (call.path === "/api/email/e-1" && call.method === "DELETE") return { body: { ok: true } };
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
    if (call.path === "/api/email/senders/unsubscribe/preview") {
      return { body: { success: true, data: PREVIEW } };
    }
    if (call.path === "/api/email/senders/blocks/preview") {
      const data = { sender: side("news@shop.example", 3), domain: side("shop.example", 7) };
      return { body: { success: true, data } };
    }
    return undefined;
  });
  const api = await signIn(page, { flags, handler: box.handler });
  await page.goto("/email/e-1?markRead=false");
  await expect(page.getByRole("heading", { level: 1, name: "Your receipt" })).toBeVisible();
  return api;
}

const MORE_CLEANUP = ["Report spam", "Block sender…", "Delete"];

/** The reader's More: in the action row on a desktop, in the top bar on a phone. */
function moreButton(page: Page) {
  const inRow = page.getByRole("toolbar", { name: "Mail actions" }).getByRole("button", {
    name: "More",
    exact: true,
  });
  const inTopBar = page.getByRole("button", { name: "More", exact: true }).locator("visible=true");
  return page.viewportSize()?.width === DESKTOP.width ? inRow : inTopBar;
}

async function openMore(page: Page) {
  await moreButton(page).click();
  const menu = page.getByRole("menu", { name: "More" });
  await expect(menu).toBeVisible();
  return menu;
}

/** The menu's last item labels (the clean-up entries come last). */
async function lastItems(menu: ReturnType<Page["getByRole"]>, count: number) {
  const items = await menu.getByRole("menuitem").allInnerTexts();
  return items.slice(-count).map((text) => text.split("\n")[0]?.trim());
}

test.use({ timezoneId: "Asia/Seoul" });
test.describe.configure({ timeout: 90_000 });

test.describe("phone 390×844", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("bottom bar is exactly Reply · Later · Done; More ends Report spam, Block sender…, Delete", async ({
    page,
  }) => {
    await openReader(page, FLAGS_ON);
    const bar = page.getByRole("toolbar", { name: "Mail actions" });
    await expect(bar.getByRole("button")).toHaveText(["Reply", "Later", "Done"]);
    await expectTargets(bar);
    await expect(page.getByRole("button", { name: "Unsubscribe", exact: true })).toBeVisible();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "phone-en-light-reader");

    const menu = await openMore(page);
    expect(await lastItems(menu, 3)).toEqual(MORE_CLEANUP);
    await expect(menu.getByRole("menuitem", { name: /Unsubscribe/ })).toHaveCount(0);
    await expectTargets(menu);
    await shot(page, "phone-en-light-reader-more");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  });

  test("Delete asks nothing, goes through the action service and leaves with an undo", async ({
    page,
  }) => {
    const api = await openReader(page, FLAGS_ON);
    const menu = await openMore(page);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    await expect.poll(() => api.writes("/api/email/actions").length).toBe(1);
    expect(api.writes("/api/email/actions")[0]?.body).toEqual({ action: "trash", ids: ["e-1"] });
    expect(api.writes("/api/email/e-1")).toEqual([]);
    await expect(page).toHaveURL(/\/email(\?|$)/);
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => api.writes("/api/email/actions/b-1/undo").length).toBe(1);
  });

  test("Block sender… from More opens the block sheet; Unsubscribe in the header opens its sheet", async ({
    page,
  }) => {
    await openReader(page, FLAGS_ON);
    const menu = await openMore(page);
    await menu.getByRole("menuitem", { name: "Block sender…" }).click();
    const block = page.getByRole("dialog", { name: "Block sender" });
    await expect(block.getByRole("radio", { name: /Only news@shop\.example/ })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(block).toHaveCount(0);

    await page.getByRole("button", { name: "Unsubscribe", exact: true }).click();
    const unsubscribe = page.getByRole("dialog", { name: "Unsubscribe from Weekly Digest?" });
    await expect(unsubscribe.getByRole("switch", { name: /Also archive 2/ })).toBeVisible();
    await shot(page, "phone-en-light-reader-unsubscribe");
  });
});

test.describe("desktop 1440×900", () => {
  test.use({ viewport: DESKTOP });

  test("More holds Report spam, Block sender… last; keyboard focus is visible", async ({
    page,
  }) => {
    await openReader(page, FLAGS_ON);
    const menu = await openMore(page);
    expect(await lastItems(menu, 2)).toEqual(["Report spam", "Block sender…"]);
    // Delete is a button of its own here.
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
    await shot(page, "desktop-en-light-reader-more");
    await page.keyboard.press("End");
    await expect(menu.getByRole("menuitem", { name: "Block sender…" })).toBeFocused();
    expect(await focusVisible(page)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(moreButton(page)).toBeFocused();
  });

  test("Delete is a button in the action row and trashes this mail without a confirm", async ({
    page,
  }) => {
    const api = await openReader(page, FLAGS_ON);
    await page
      .getByRole("toolbar", { name: "Mail actions" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect.poll(() => api.writes("/api/email/actions").length).toBe(1);
    expect(api.writes("/api/email/actions")[0]?.body).toEqual({ action: "trash", ids: ["e-1"] });
  });

  test("Report spam from More posts the spam action for this mail", async ({ page }) => {
    const api = await openReader(page, FLAGS_ON);
    const menu = await openMore(page);
    await menu.getByRole("menuitem", { name: "Report spam" }).click();
    await expect.poll(() => api.writes("/api/email/actions").length).toBe(1);
    expect(api.writes("/api/email/actions")[0]?.body).toEqual({ action: "spam", ids: ["e-1"] });
  });

  test("flags off: Delete keeps its confirm, Unsubscribe stays in More", async ({ page }) => {
    const api = await openReader(page, FLAGS_OFF);
    const menu = await openMore(page);
    await expect(menu.getByRole("menuitem", { name: "Report spam" })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Block sender…" })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Unsubscribe" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page
      .getByRole("toolbar", { name: "Mail actions" })
      .getByRole("button", { name: "Delete" })
      .click();
    const confirm = page.getByRole("dialog", { name: "Move email to trash?" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Move to trash" }).click();
    await expect.poll(() => api.writes("/api/email/e-1").length).toBe(1);
    expect(api.writes("/api/email/e-1")[0]?.method).toBe("DELETE");
    expect(api.calls.some((call) => call.path.startsWith("/api/email/actions"))).toBe(false);
    expect(api.calls.some((call) => call.path.startsWith("/api/email/senders"))).toBe(false);
  });
});
