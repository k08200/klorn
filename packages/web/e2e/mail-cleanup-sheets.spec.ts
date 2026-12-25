import type { Page } from "@playwright/test";
import {
  type ApiCall,
  DESKTOP,
  expect,
  expectFocusTrapped,
  expectTargets,
  expectTheme,
  FLAGS_ON,
  type Flags,
  focusVisible,
  type Handler,
  horizontalOverflow,
  listMail,
  lowestContrast,
  MINUTE,
  mailbox,
  PHONE,
  settle,
  shot,
  signIn,
  switchContrast,
  test,
} from "./support/mail-cleanup";

/**
 * The clean-up sheets with the /me flags on (docs/design/mail-cleanup-actions.md
 * PR3-PR5, decisions 1, 3, 4 and 5), every API call mocked: Block sender (Spam by
 * default, Trash / Archive, "move the mail already here" on, no domain block for
 * a public mailbox domain), Unsubscribe (one-click or mailto with the sending
 * account, "also archive" on, "also block" only with both flags and off, the
 * body carrying `alsoBlock` only when ticked), Recently cleaned (Restore, Retry
 * restore) and Settings → Blocked senders (unblock with an optional restore).
 *
 * Runs locally with Chromium; CI runs it only once the web e2e workflow exists.
 */

const ROWS = [
  listMail("e-1", "Your receipt", { unsubscribable: true }),
  listMail("e-4", "Security alert", {
    from: "Alerts <alerts@gmail.com>",
    senderEmail: "alerts@gmail.com",
  }),
];

const NOW = Date.now();
const iso = (offsetMinutes: number) => new Date(NOW + offsetMinutes * MINUTE).toISOString();

function side(value: string, count: number) {
  return { value, count, truncated: false, blockId: null };
}

type Preview = Record<string, unknown>;

const ONE_CLICK: Preview = {
  emailId: "e-1",
  sender: "news@shop.example",
  displayName: "Weekly Digest",
  linkedInboxAccountId: null,
  accountLabel: null,
  method: "one-click",
  mailtoRecipient: null,
  linkHost: "shop.example",
  archivable: 5,
  archiveTooMany: false,
};

const MAILTO: Preview = {
  ...ONE_CLICK,
  linkedInboxAccountId: "inbox-2",
  accountLabel: "work@example.com",
  method: "mailto",
  mailtoRecipient: "unsubscribe@lists.example",
};

/** The sender routes, with the unsubscribe preview the test picks. */
function senders(preview: Preview): Handler {
  return (call: ApiCall) => {
    const body = (call.body ?? {}) as Record<string, unknown>;
    if (call.path === "/api/email/senders/blocks/preview") {
      const data =
        body.emailId === "e-4"
          ? { sender: side("alerts@gmail.com", 2), domain: null }
          : { sender: side("news@shop.example", 3), domain: side("shop.example", 7) };
      return { body: { success: true, data } };
    }
    if (call.path === "/api/email/senders/blocks" && call.method === "POST") {
      const block = {
        id: "blk-1",
        scope: body.scope,
        value: body.scope === "DOMAIN" ? "shop.example" : "news@shop.example",
        mode: body.mode,
        source: "UI",
        appliedCount: 0,
        lastAppliedAt: null,
        createdAt: iso(0),
      };
      const existing = body.applyToExisting ? { status: "DONE", requested: 3, succeeded: 3 } : null;
      return { body: { success: true, data: { block, existing } } };
    }
    if (call.path === "/api/email/senders/unsubscribe/preview") {
      return { body: { success: true, data: preview } };
    }
    if (call.path === "/api/email/senders/unsubscribe") {
      const archive = body.alsoArchive
        ? { batchId: "b-u", status: "RUNNING", requested: 5, succeeded: 0, failed: 0 }
        : null;
      const block = body.alsoBlock
        ? {
            status: "BLOCKED",
            id: "blk-2",
            scope: "SENDER",
            value: "news@shop.example",
            mode: "SPAM",
          }
        : null;
      const unsubscribe = { method: preview.method, done: true };
      return {
        body: { success: true, data: { unsubscribe, ledgerBatchId: "u-1", archive, block } },
      };
    }
    return undefined;
  };
}

async function openList(page: Page, flags: Flags = FLAGS_ON, preview: Preview = ONE_CLICK) {
  const box = mailbox(ROWS, senders(preview));
  const api = await signIn(page, { flags, handler: box.handler });
  await page.goto("/email");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
  return api;
}

test.use({ timezoneId: "Asia/Seoul" });
test.describe.configure({ timeout: 90_000 });

test.describe("phone 390×844", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  async function fromRowSheet(page: Page, subject: string, entry: string) {
    await page.getByRole("button", { name: `More actions: ${subject}` }).click();
    await page.getByRole("dialog").getByRole("button", { name: entry }).click();
  }

  test("Block sender: Spam by default, existing mail moves, Trash picked → POST; 44px; Escape", async ({
    page,
  }) => {
    const api = await openList(page);
    await fromRowSheet(page, "Your receipt", "Block sender…");
    const sheet = page.getByRole("dialog", { name: "Block sender" });
    await expect(sheet.getByRole("radio", { name: /Only news@shop\.example/ })).toBeChecked();
    await expect(sheet.getByRole("radio", { name: /Everyone at shop\.example/ })).toBeEnabled();
    await expect(sheet.getByRole("radio", { name: "Spam" })).toBeChecked();
    await expect(
      sheet.getByRole("checkbox", { name: /Also move the mail already here/ }),
    ).toBeChecked();
    await expect(sheet.getByText("3 mails in Klorn now").first()).toBeVisible();
    await expectTargets(sheet);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "phone-en-light-block-sheet");
    await expectFocusTrapped(page, sheet);

    await sheet.getByRole("radio", { name: "Trash" }).click();
    await sheet.getByRole("button", { name: "Block", exact: true }).click();
    await expect(page.getByText("Blocked news@shop.example and moved 3 mails.")).toBeVisible();
    await expect(sheet).toHaveCount(0);
    expect(api.writes("/api/email/senders/blocks/preview")[0]?.body).toEqual({ emailId: "e-1" });
    expect(api.writes("/api/email/senders/blocks")[0]?.body).toEqual({
      scope: "SENDER",
      emailId: "e-1",
      mode: "TRASH",
      applyToExisting: true,
    });
  });

  test("Block sender: a public mailbox domain can't be blocked as a whole", async ({ page }) => {
    const api = await openList(page);
    await fromRowSheet(page, "Security alert", "Block sender…");
    const sheet = page.getByRole("dialog", { name: "Block sender" });
    await expect(sheet.getByRole("radio", { name: /Only alerts@gmail\.com/ })).toBeChecked();
    await expect(sheet.getByRole("radio", { name: /The whole domain/ })).toBeDisabled();
    await expect(sheet.getByText(/public mailbox domain can't be blocked/)).toBeVisible();
    await shot(page, "phone-en-light-block-sheet-public-domain");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    expect(api.writes("/api/email/senders/blocks")).toEqual([]);
  });

  test("Unsubscribe one-click: archive on, block offered and off; the body has no alsoBlock", async ({
    page,
  }) => {
    const api = await openList(page);
    await fromRowSheet(page, "Your receipt", "Unsubscribe…");
    const sheet = page.getByRole("dialog", { name: "Unsubscribe from Weekly Digest?" });
    await expect(sheet.getByText(/one-click request the list itself offers/)).toBeVisible();
    await expect(sheet.getByText("This can't be undone.")).toBeVisible();
    const archive = sheet.getByRole("switch", { name: /Also archive 5 existing emails/ });
    const block = sheet.getByRole("switch", { name: "Also block this sender" });
    await expect(archive).toHaveAttribute("aria-checked", "true");
    await expect(block).toHaveAttribute("aria-checked", "false");
    await expectTargets(sheet);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "phone-en-light-unsubscribe-one-click");

    await sheet.getByRole("button", { name: "Unsubscribe and archive" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByText(/Unsubscribed\./).first()).toBeVisible();
    expect(api.writes("/api/email/senders/unsubscribe")[0]?.body).toEqual({
      emailId: "e-1",
      alsoArchive: true,
      confirmedRecipient: null,
    });
  });

  test("Unsubscribe mailto: names the sending account and recipient; ticked block → alsoBlock", async ({
    page,
  }) => {
    const api = await openList(page, FLAGS_ON, MAILTO);
    await fromRowSheet(page, "Your receipt", "Unsubscribe…");
    const sheet = page.getByRole("dialog", { name: "Unsubscribe from Weekly Digest?" });
    await expect(
      sheet.getByText(
        "Klorn sends an unsubscribe email from work@example.com to unsubscribe@lists.example.",
      ),
    ).toBeVisible();
    await expect(sheet.getByText("Klorn keeps a receipt of that email.")).toBeVisible();
    await expect(sheet.getByText("news@shop.example · work@example.com")).toBeVisible();
    await shot(page, "phone-en-light-unsubscribe-mailto");

    await sheet.getByRole("switch", { name: /Also archive 5/ }).click();
    await sheet.getByRole("switch", { name: "Also block this sender" }).click();
    await sheet.getByRole("button", { name: "Unsubscribe", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    expect(api.writes("/api/email/senders/unsubscribe")[0]?.body).toEqual({
      emailId: "e-1",
      alsoArchive: false,
      confirmedRecipient: "unsubscribe@lists.example",
      alsoBlock: true,
    });
  });

  for (const theme of ["light", "dark"] as const) {
    test(`Unsubscribe switches read in ${theme}: labels at 4.5:1, track and thumb at 3:1, focus ring`, async ({
      page,
    }) => {
      const box = mailbox(ROWS, senders(ONE_CLICK));
      await signIn(page, { flags: FLAGS_ON, theme, handler: box.handler });
      await page.goto("/email");
      await expectTheme(page, theme);
      await fromRowSheet(page, "Your receipt", "Unsubscribe…");
      const sheet = page.getByRole("dialog", { name: "Unsubscribe from Weekly Digest?" });
      const archive = sheet.getByRole("switch", { name: /Also archive 5/ });
      const block = sheet.getByRole("switch", { name: "Also block this sender" });
      await expect(block).toBeVisible();
      await settle(page);
      for (const control of [archive, block]) {
        // The switch's own visible label (aria-labelledby), nothing else.
        const label = page.locator(`[id="${await control.getAttribute("aria-labelledby")}"]`);
        const worst = await lowestContrast(label);
        expect(worst.text, "label measured").not.toBe("");
        expect(worst.ratio, `label "${worst.text}"`).toBeGreaterThanOrEqual(4.5);
      }
      for (const control of [archive, block]) {
        const { track, thumb } = await switchContrast(control);
        expect(track, "track against the sheet").toBeGreaterThanOrEqual(3);
        expect(thumb, "thumb against the track").toBeGreaterThanOrEqual(3);
      }
      await block.focus();
      await page.keyboard.press("Space");
      await expect(block).toHaveAttribute("aria-checked", "true");
      expect(await focusVisible(page)).toBe(true);
      const on = await switchContrast(block);
      expect(on.track).toBeGreaterThanOrEqual(3);
      expect(on.thumb).toBeGreaterThanOrEqual(3);
      await shot(page, `phone-en-${theme}-unsubscribe-switches`);
    });
  }

  test("Unsubscribe without the block flag: no Also block switch", async ({ page }) => {
    await openList(page, { ...FLAGS_ON, senderBlock: false });
    await fromRowSheet(page, "Your receipt", "Unsubscribe…");
    const sheet = page.getByRole("dialog", { name: "Unsubscribe from Weekly Digest?" });
    await expect(sheet.getByRole("switch", { name: /Also archive 5/ })).toBeVisible();
    await expect(sheet.getByRole("switch", { name: "Also block this sender" })).toHaveCount(0);
  });
});

const BATCHES = [
  {
    id: "b-10",
    action: "trash",
    source: "UI",
    status: "DONE",
    requested: 3,
    succeeded: 3,
    failed: 0,
    undoFailed: 0,
    undoExpiresAt: iso(30 * 24 * 60),
    undoneAt: null,
    createdAt: iso(-5),
  },
  {
    id: "b-11",
    action: "spam",
    source: "UI",
    status: "PARTIAL",
    requested: 4,
    succeeded: 4,
    failed: 0,
    undoFailed: 2,
    undoExpiresAt: iso(30 * 24 * 60),
    undoneAt: null,
    createdAt: iso(-60),
  },
  {
    id: "b-12",
    action: "archive",
    source: "UI",
    status: "UNDONE",
    requested: 2,
    succeeded: 2,
    failed: 0,
    undoFailed: 0,
    undoExpiresAt: iso(30 * 24 * 60),
    undoneAt: iso(-10),
    createdAt: iso(-120),
  },
];

const recent: Handler = (call) =>
  call.path === "/api/email/actions" && call.method === "GET"
    ? { body: { success: true, data: { batches: BATCHES } } }
    : undefined;

async function openRecent(page: Page) {
  const box = mailbox(ROWS, recent);
  const api = await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  await page.goto("/email");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Recently cleaned" }).click();
  const sheet = page.getByRole("dialog", { name: "Recently cleaned" });
  await expect(sheet.getByText("3 moved to Trash")).toBeVisible();
  return { api, sheet };
}

for (const [name, viewport] of [
  ["phone 390×844", PHONE],
  ["desktop 1440×900", DESKTOP],
] as const) {
  test.describe(name, () => {
    const phone = viewport === PHONE;
    test.use({ viewport, hasTouch: phone, isMobile: phone });

    test("Recently cleaned: Restore while the undo is open, Retry restore after a partial one", async ({
      page,
    }) => {
      const { api, sheet } = await openRecent(page);
      await expect(sheet.getByRole("button", { name: "Restore: 3 moved to Trash" })).toBeVisible();
      await expect(
        sheet.getByRole("button", { name: "Retry restore: 4 reported as spam" }),
      ).toBeVisible();
      await expect(sheet.getByText("2 weren't restored")).toBeVisible();
      await expect(sheet.getByRole("button", { name: /2 archived/ })).toHaveCount(0);
      if (phone) await expectTargets(sheet);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `${phone ? "phone" : "desktop"}-en-light-recently-cleaned`);

      await sheet.getByRole("button", { name: "Restore: 3 moved to Trash" }).click();
      await expect.poll(() => api.writes("/api/email/actions/b-10/undo").length).toBe(1);
      await expect(page.getByText("Restored.").first()).toBeVisible();
    });
  });
}

const BLOCKS = [
  {
    id: "blk-1",
    scope: "SENDER",
    value: "news@shop.example",
    mode: "SPAM",
    source: "UI",
    appliedCount: 4,
    lastAppliedAt: iso(-30),
    createdAt: iso(-3000),
    restorable: 6,
  },
  {
    id: "blk-2",
    scope: "DOMAIN",
    value: "promo.example",
    mode: "ARCHIVE",
    source: "CHAT",
    appliedCount: 0,
    lastAppliedAt: null,
    createdAt: iso(-6000),
    restorable: 0,
  },
];

function blocksApi(): Handler {
  let blocks = BLOCKS;
  return (call) => {
    // The rest of Settings → Lanes & rules.
    if (call.path === "/api/email/rules/pins") return { body: { pins: [] } };
    if (call.path === "/api/teams") return { body: { teams: [] } };
    if (call.path === "/api/email/senders/blocks" && call.method === "GET") {
      return { body: { success: true, data: { blocks } } };
    }
    if (call.path === "/api/email/senders/blocks/blk-1" && call.method === "DELETE") {
      blocks = blocks.filter((block) => block.id !== "blk-1");
      return { body: { success: true, data: { id: "blk-1", removed: true, restoring: 4 } } };
    }
    return undefined;
  };
}

for (const [name, viewport] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  test.describe(`Settings → Blocked senders, ${name}`, () => {
    const phone = viewport === PHONE;
    test.use({ viewport, hasTouch: phone, isMobile: phone });

    test("lists blocks; unblock with restore → DELETE ?restoreMoved=true", async ({ page }) => {
      const api = await signIn(page, { flags: FLAGS_ON, handler: blocksApi() });
      await page.goto("/settings/lanes");
      const panel = page
        .locator("div")
        .filter({ has: page.getByRole("heading", { name: "Blocked senders" }) })
        .last();
      await expect(panel.getByText("news@shop.example")).toBeVisible();
      await expect(panel.getByText("@promo.example")).toBeVisible();
      await expect(panel.getByText("Spam · 4 moved since blocking")).toBeVisible();
      if (phone) await expectTargets(panel);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
      // Nothing floating (the assistant button) sits on an Unblock once it is
      // scrolled as far up as the page allows.
      for (const unblock of await panel.getByRole("button", { name: /^Unblock / }).all()) {
        const onTop = await unblock.evaluate((button) => {
          button.scrollIntoView({ block: "center" });
          const box = button.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return hit !== null && button.contains(hit);
        });
        expect(onTop, (await unblock.textContent()) ?? "Unblock").toBe(true);
      }
      await shot(page, `${name}-en-light-blocked-senders`);

      // Nothing to bring back: nothing is offered.
      await panel.getByRole("button", { name: "Unblock @promo.example" }).click();
      const empty = page.getByRole("dialog", { name: "Unblock @promo.example?" });
      await expect(empty).toBeVisible();
      await expect(empty.getByRole("checkbox")).toHaveCount(0);
      await empty.getByRole("button", { name: "Cancel" }).click();
      await expect(empty).toBeHidden();

      await panel.getByRole("button", { name: "Unblock news@shop.example" }).click();
      const sheet = page.getByRole("dialog", { name: "Unblock news@shop.example?" });
      const restore = sheet.getByRole("checkbox", { name: /Also bring back the mail.*\(6\)/ });
      await expect(restore).toBeChecked();
      await shot(page, `${name}-en-light-unblock`);
      await sheet.getByRole("button", { name: "Unblock", exact: true }).click();
      await expect(
        page.getByText("Unblocked news@shop.example. Bringing its mail back in the background."),
      ).toBeVisible();
      await expect(panel.getByText("news@shop.example")).toHaveCount(0);
      const deleted = api.writes().find((call) => call.method === "DELETE");
      expect(deleted).toMatchObject({
        path: "/api/email/senders/blocks/blk-1",
        search: "?restoreMoved=true",
      });
    });
  });
}

test.describe("Settings → Blocked senders, flag off", () => {
  test("senderBlock off: the panel isn't there and the blocks are never read", async ({ page }) => {
    const flags = { ...FLAGS_ON, senderBlock: false };
    const api = await signIn(page, { flags, handler: blocksApi() });
    await page.goto("/settings/lanes");
    await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Blocked senders" })).toHaveCount(0);
    expect(api.calls.some((call) => call.path.startsWith("/api/email/senders/blocks"))).toBe(false);
  });
});
