import type { Locator, Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  expectFocusTrapped,
  expectTargets,
  FLAGS_OFF,
  FLAGS_ON,
  type Flags,
  focusVisible,
  HASH,
  type Handler,
  horizontalOverflow,
  listMail,
  MINUTE,
  mailbox,
  PHONE,
  shot,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The mail list's clean-up surfaces with the /me flags on
 * (docs/design/mail-cleanup-actions.md PR3-PR5), every API call mocked: the
 * phone row sheet and the desktop row menu (Report spam, Unsubscribe…, Block
 * sender…, Delete last), swipes keeping their sides, the selection bar's
 * Delete / Report spam with their request bodies and undo, decision 7's
 * confirm over 20, and the lane "Clean up…" plan → review → confirm. With the
 * flags off none of it shows and the old routes are used.
 *
 * Runs locally with Chromium; CI runs it only once the web e2e workflow exists.
 */

const ROWS = [
  listMail("e-1", "Your receipt", { unsubscribable: true }),
  listMail("e-2", "Weekly picks", { unsubscribable: true }),
  listMail("e-3", "Order shipped"),
];

const CLEANUP_ORDER = ["Report spam", "Unsubscribe…", "Block sender…", "Delete"];

function plan(action: string, count: number) {
  return {
    planId: "plan-1",
    action,
    count,
    idsHash: HASH,
    expiresAt: new Date(Date.now() + 15 * MINUTE).toISOString(),
    topSenders: [{ address: "news@shop.example", count }],
    sample: [
      {
        id: "e-9",
        from: "Weekly Digest <news@shop.example>",
        subject: "Old newsletter",
        receivedAt: new Date(Date.now() - 40 * 24 * 60 * MINUTE).toISOString(),
      },
    ],
  };
}

/** Plans and their confirm / cancel, on top of the mailbox. */
const plans: Handler = (call) => {
  if (call.path === "/api/email/actions/plan") {
    const { action } = call.body as { action: string };
    return { body: { success: true, data: plan(action, 12) } };
  }
  if (call.path === "/api/email/actions/plans/plan-1/confirm") {
    const data = { batchId: "b-plan", status: "DONE", requested: 12, succeeded: 12, failed: [] };
    return { body: { success: true, data } };
  }
  if (call.path === "/api/email/actions/plans/plan-1/cancel") {
    return { body: { success: true, data: { planId: "plan-1" } } };
  }
  return undefined;
};

async function openList(page: Page, flags: Flags, rows = ROWS, lane = "INFO") {
  const box = mailbox(rows, plans);
  const api = await signIn(page, { flags, handler: box.handler, lane });
  await page.goto("/email");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
  return { api, box };
}

function row(page: Page, subject: string): Locator {
  return page.getByTestId("mail-row").filter({ hasText: subject });
}

/** Picks a row with the mouse: its checkbox shows on hover (desktop). */
async function pick(page: Page, subject: string) {
  const box = page.getByRole("checkbox", { name: `Select: ${subject}`, exact: true });
  await page.getByTestId("mail-row").filter({ has: box }).hover();
  await box.check();
}

/** A one-finger horizontal swipe across a row, through the touch pipeline. */
async function swipe(page: Page, target: Locator, fraction: number) {
  const box = await target.boundingBox();
  if (!box) throw new Error("row not on screen");
  const y = box.y + box.height / 2;
  const startX = box.x + box.width / 2;
  const endX = startX + box.width * fraction;
  const cdp = await page.context().newCDPSession(page);
  const point = (x: number) => [{ x, y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(startX) });
  for (let step = 1; step <= 12; step += 1) {
    const x = startX + ((endX - startX) * step) / 12;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(x) });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** The lane chips' sideways-scrolling track does not contain `target`. */
async function outsideChipTrack(page: Page, target: Locator): Promise<boolean> {
  const chip = await page.getByRole("button", { name: /^Info/ }).first().elementHandle();
  return target.evaluate((element, chip) => {
    let track = chip as HTMLElement | null;
    while (track && !["auto", "scroll"].includes(getComputedStyle(track).overflowX)) {
      track = track.parentElement;
    }
    if (!track || track === document.scrollingElement) throw new Error("no chip track");
    return !track.contains(element);
  }, chip);
}

test.use({ timezoneId: "Asia/Seoul" });
test.describe.configure({ timeout: 90_000 });

test.describe("phone 390×844", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("row sheet: Report spam, Unsubscribe…, Block sender…, Delete last, all 44px; Escape returns focus", async ({
    page,
  }) => {
    await openList(page, FLAGS_ON);
    const opener = page.getByRole("button", { name: "More actions: Your receipt" });
    await opener.click();
    const sheet = page.getByRole("dialog");
    const section = sheet.getByRole("list").last();
    await expect(section.getByRole("listitem")).toHaveText(CLEANUP_ORDER);
    await expectTargets(sheet);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "phone-en-light-row-sheet");

    await expectFocusTrapped(page, sheet);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test("a mail that isn't list mail has no Unsubscribe…", async ({ page }) => {
    await openList(page, FLAGS_ON);
    await page.getByRole("button", { name: "More actions: Order shipped" }).click();
    const section = page.getByRole("dialog").getByRole("list").last();
    await expect(section.getByRole("listitem")).toHaveText([
      "Report spam",
      "Block sender…",
      "Delete",
    ]);
  });

  test("swipes keep their sides with the flags on: right archives on the service, left is Later", async ({
    page,
  }) => {
    const { api } = await openList(page, FLAGS_ON);
    const archived = page.waitForRequest(
      (req) => req.method() === "POST" && new URL(req.url()).pathname === "/api/email/actions",
    );
    await swipe(page, row(page, "Your receipt"), 0.45);
    await (await archived).response();
    expect(api.writes("/api/email/actions")[0]?.body).toEqual({ action: "archive", ids: ["e-1"] });
    await expect(row(page, "Your receipt")).toHaveCount(0);
    await expect(row(page, "Weekly picks").locator("button:disabled")).toHaveCount(0);

    const later = page.waitForRequest(
      (req) => req.method() === "POST" && new URL(req.url()).pathname === "/api/email/e-2/later",
    );
    await swipe(page, row(page, "Weekly picks"), -0.45);
    await later;
    expect(api.writes("/api/email/bulk")).toEqual([]);
  });

  test("Clean up… is a 44px target outside the scrolling lane chips, on Info and Silent only", async ({
    page,
  }) => {
    await openList(page, FLAGS_ON);
    const open = page.getByRole("button", { name: "Clean up…" });
    await expect(open).toBeVisible();
    expect((await open.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(await outsideChipTrack(page, open)).toBe(true);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "phone-en-light-list");

    await page
      .getByRole("button", { name: /^Silent/ })
      .first()
      .click();
    await expect(open).toBeVisible();
    await page
      .getByRole("button", { name: /^Queue/ })
      .first()
      .click();
    await expect(page.getByRole("button", { name: "Clean up…" })).toHaveCount(0);
  });

  test("selection bar: Report spam and Delete at 44px post the picked ids; Undo restores", async ({
    page,
  }) => {
    const { api } = await openList(page, FLAGS_ON);
    await page.getByRole("button", { name: "More actions: Your receipt" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Select" }).click();
    await page.getByRole("checkbox", { name: "Select: Weekly picks" }).click();
    const bar = page.getByText("2 selected").locator("..");
    await expect(bar.getByRole("button", { name: "Report spam" })).toBeVisible();
    await expectTargets(bar);
    await shot(page, "phone-en-light-selection-bar");

    await bar.getByRole("button", { name: "Report spam" }).click();
    await expect(page.getByRole("status").filter({ hasText: "2 reported as spam" })).toBeVisible();
    expect(api.writes("/api/email/actions")[0]?.body).toEqual({
      action: "spam",
      ids: ["e-1", "e-2"],
    });
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => api.writes("/api/email/actions/b-1/undo").length).toBe(1);
    await expect(row(page, "Your receipt")).toHaveCount(1);
  });
});

test.describe("desktop 1440×900", () => {
  test.use({ viewport: DESKTOP });

  async function openRowMenu(page: Page, subject: string) {
    const target = row(page, subject);
    await target.hover();
    const trigger = target.getByRole("button", { name: "More actions" });
    await trigger.click();
    const menu = page.getByRole("menu", { name: "More actions" });
    await expect(menu).toBeVisible();
    return { trigger, menu };
  }

  test("row menu: Report spam, Unsubscribe…, Block sender…, Delete last; keyboard and Escape", async ({
    page,
  }) => {
    await openList(page, FLAGS_ON);
    const { trigger, menu } = await openRowMenu(page, "Your receipt");
    await expect(menu.getByRole("menuitem")).toHaveText(CLEANUP_ORDER);
    await shot(page, "desktop-en-light-row-menu");
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "Unsubscribe…" })).toBeFocused();
    expect(await focusVisible(page)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await focusVisible(page)).toBe(true);
  });

  test("Delete one mail: no confirm, the row leaves, Undo posts the batch's undo", async ({
    page,
  }) => {
    const { api } = await openList(page, FLAGS_ON);
    const { menu } = await openRowMenu(page, "Your receipt");
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Moved to Trash" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row(page, "Your receipt")).toHaveCount(0);
    expect(api.writes("/api/email/actions")[0]?.body).toEqual({ action: "trash", ids: ["e-1"] });
    await shot(page, "desktop-en-light-deleted-undo");

    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => api.writes("/api/email/actions/b-1/undo").length).toBe(1);
    await expect(row(page, "Your receipt")).toHaveCount(1);
  });

  test("selection bar: Delete and Report spam post the ids; more than 20 asks first", async ({
    page,
  }) => {
    const many = Array.from({ length: 22 }, (_, i) => listMail(`m-${i + 1}`, `Promo ${i + 1}`));
    const { api } = await openList(page, FLAGS_ON, many);
    for (const mail of many) await pick(page, String(mail.subject));
    const bar = page.getByText("22 selected").locator("..");
    await bar.getByRole("button", { name: "Delete" }).click();
    const confirm = page.getByRole("dialog", { name: "Delete 22 mails?" });
    await expect(confirm).toBeVisible();
    await expectFocusTrapped(page, confirm, 4);
    await shot(page, "desktop-en-light-confirm-over-20");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect(api.writes("/api/email/actions")).toEqual([]);

    await bar.getByRole("button", { name: "Delete" }).click();
    await confirm.getByRole("button", { name: "Move to Trash" }).click();
    await expect(page.getByRole("status").filter({ hasText: "22 moved to Trash" })).toBeVisible();
    expect(api.writes("/api/email/actions")[0]?.body).toEqual({
      action: "trash",
      ids: many.map((mail) => mail.id),
    });
  });

  test("All from {sender}… reviews a from-selector plan, then confirms it", async ({ page }) => {
    const { api } = await openList(page, FLAGS_ON);
    await pick(page, "Your receipt");
    await pick(page, "Weekly picks");
    await page.getByRole("button", { name: "All from news@shop.example…" }).click();
    const sheet = page.getByRole("dialog", { name: "All mail from news@shop.example" });
    await sheet.getByRole("button", { name: "Delete" }).click();
    await sheet.getByRole("button", { name: "Review" }).click();
    await expect(sheet.getByText("12 will move to Trash")).toBeVisible();
    expect(api.writes("/api/email/actions/plan")[0]?.body).toEqual({
      action: "trash",
      selector: { from: "news@shop.example" },
    });
    await sheet.getByRole("button", { name: "Move 12 to Trash" }).click();
    await expect(page.getByRole("status").filter({ hasText: "12 moved to Trash" })).toBeVisible();
    expect(api.writes("/api/email/actions/plans/plan-1/confirm")[0]?.body).toEqual({
      idsHash: HASH,
    });
  });

  test("lane Clean up…: Archive older than 7 days → review → confirm; leaving a review cancels it", async ({
    page,
  }) => {
    const { api } = await openList(page, FLAGS_ON);
    const open = page.getByRole("button", { name: "Clean up…" });
    await open.click();
    const sheet = page.getByRole("dialog", { name: "Clean up Info" });
    await sheet.getByRole("button", { name: "7 days" }).click();
    await sheet.getByRole("button", { name: "Review" }).click();
    await expect(sheet.getByText("12 will be archived")).toBeVisible();
    await shot(page, "desktop-en-light-lane-review");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect.poll(() => api.writes("/api/email/actions/plans/plan-1/cancel").length).toBe(1);
    await expect(open).toBeFocused();

    await open.click();
    await sheet.getByRole("button", { name: "7 days" }).click();
    await sheet.getByRole("button", { name: "Review" }).click();
    await sheet.getByRole("button", { name: "Archive 12" }).click();
    await expect(page.getByRole("status").filter({ hasText: /12/ })).toBeVisible();
    // Two reviews (the cancelled one and this one), each the same selector.
    expect(api.writes("/api/email/actions/plan")).toHaveLength(2);
    for (const post of api.writes("/api/email/actions/plan")) {
      expect(post.body).toEqual({
        action: "archive",
        selector: { lanes: ["INFO"], olderThanDays: 7 },
      });
    }
    expect(api.writes("/api/email/actions/plans/plan-1/confirm")).toHaveLength(1);
  });

  test("flags off: no row menu, no Clean up…, no Delete or Report spam on the bar; Archive posts /api/email/bulk", async ({
    page,
  }) => {
    const { api } = await openList(page, FLAGS_OFF);
    const target = row(page, "Your receipt");
    await target.hover();
    await expect(target.getByRole("button", { name: "Archive" })).toBeVisible();
    await expect(target.getByRole("button", { name: "More actions" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Clean up…" })).toHaveCount(0);

    await pick(page, "Your receipt");
    const bar = page.getByText("1 selected").locator("..");
    await expect(bar.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await expect(bar.getByRole("button", { name: "Report spam" })).toHaveCount(0);
    await expect(bar.getByRole("button", { name: /All from/ })).toHaveCount(0);
    await bar.getByRole("button", { name: "Archive" }).click();
    await expect.poll(() => api.writes("/api/email/bulk").length).toBe(1);
    expect(api.writes("/api/email/bulk")[0]?.body).toEqual({ ids: ["e-1"], action: "archive" });
    expect(api.calls.some((call) => call.path.startsWith("/api/email/actions"))).toBe(false);
    expect(api.calls.some((call) => call.path.startsWith("/api/email/senders"))).toBe(false);
  });
});
