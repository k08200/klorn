import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_OFF,
  type Handler,
  listMail,
  mailbox,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * A new mail survives being closed (#2114), in both compose surfaces: the
 * docked card (MAIL_V3) and the older dialog. Escape and Close keep the mail
 * and its attachment for the next open, an Escape that ends an IME composition
 * closes nothing, and Cancel discards only after asking. Every API call mocked.
 */

const ROWS = [listMail("e-1", "Your receipt")];

async function openMail(page: Page, mailV3: boolean, extra?: Handler) {
  const box = mailbox(ROWS);
  const handler: Handler = (call) => {
    if (call.path === "/api/auth/me") {
      return { body: { user: { ...signedInUser(FLAGS_OFF), mailV3 } } };
    }
    return extra?.(call) ?? box.handler(call);
  };
  await signIn(page, { flags: FLAGS_OFF, handler });
  await page.goto("/email");
  await expect(page.getByText("Your receipt")).toBeVisible();
}

const card = (page: Page) => page.getByRole("dialog", { name: "New message" });
const field = (page: Page, name: string) => card(page).getByRole("textbox", { name, exact: true });
const button = (page: Page, name: string) => card(page).getByRole("button", { name, exact: true });

async function openCompose(page: Page) {
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  await expect(card(page)).toBeVisible();
}

/** The older dialog asks once more before it sends. */
const confirmSend = (page: Page) =>
  page
    .getByRole("dialog", { name: "Send this email?" })
    .getByRole("button", { name: "Send", exact: true })
    .click();

async function write(page: Page, body: string) {
  await field(page, "Recipient").fill("dana@example.com");
  await field(page, "Subject").fill("Renewal");
  await field(page, "Message").fill(body);
}

for (const [name, mailV3] of [
  ["docked card (MAIL_V3)", true],
  ["dialog", false],
] as const) {
  test.describe(name, () => {
    test.use({ viewport: DESKTOP });

    test("words written the moment the window opens stay in their field", async ({ page }) => {
      // The window puts the cursor into Recipient a moment later; here that
      // moment comes only when it is told to, after the click into Message.
      await page.addInitScript(() => {
        const w = window as unknown as { late: (() => void)[]; hold: boolean };
        const real = window.setTimeout.bind(window);
        w.late = [];
        w.hold = false;
        window.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
          if (!w.hold || ms !== 0) return real(run, ms, ...rest);
          w.late.push(run);
          return 0;
        }) as typeof window.setTimeout;
      });
      await openMail(page, mailV3);
      await page.evaluate(() => {
        (window as unknown as { hold: boolean }).hold = true;
      });
      await openCompose(page);
      await field(page, "Message").click();
      await page.evaluate(() => {
        const w = window as unknown as { late: (() => void)[]; hold: boolean };
        w.hold = false;
        for (const run of w.late) run();
      });
      await page.keyboard.insertText("Second mail");
      await expect(field(page, "Message")).toHaveValue("Second mail");
      await expect(field(page, "Recipient")).toHaveValue("");
    });

    test("Escape and Close keep the mail and its attachment", async ({ page }) => {
      await openMail(page, mailV3);
      await openCompose(page);
      await write(page, "Half written");
      await card(page)
        .locator('input[type="file"]')
        .setInputFiles({ name: "terms.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
      await expect(button(page, "Remove terms.txt")).toBeVisible();

      for (const close of [
        () => field(page, "Message").press("Escape"),
        () => button(page, "Close").click(),
      ]) {
        await close();
        await expect(card(page)).toBeHidden();
        await expect(page.getByText("Draft kept.").first()).toBeVisible();
        await openCompose(page);
        await expect(field(page, "Recipient")).toHaveValue("dana@example.com");
        await expect(field(page, "Subject")).toHaveValue("Renewal");
        await expect(field(page, "Message")).toHaveValue("Half written");
        await expect(button(page, "Remove terms.txt")).toBeVisible();
      }
    });

    test("a refusal to wait keeps the mail with its file, and it can be sent again", async ({
      page,
      consoleGuard,
    }) => {
      consoleGuard.allow(/503/);
      let tries = 0;
      await openMail(page, mailV3, (call) => {
        if (call.path !== "/api/email/compose") return undefined;
        tries += 1;
        return tries === 1
          ? { status: 503, body: { error: "busy", code: "ATTACHMENTS_BUSY" } }
          : { body: { success: true, messageId: "m-1" } };
      });
      await openCompose(page);
      await write(page, "With a file");
      await card(page)
        .locator('input[type="file"]')
        .setInputFiles({ name: "terms.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
      await button(page, "Send").click();
      if (!mailV3) await confirmSend(page);
      await expect(card(page).getByText("Your mail is still here")).toBeVisible();
      await expect(field(page, "Message")).toHaveValue("With a file");
      await expect(button(page, "Remove terms.txt")).toBeVisible();
      await shot(page, `files-busy-${mailV3 ? "card" : "dialog"}`);
      await button(page, "Send").click();
      if (!mailV3) await confirmSend(page);
      await expect(card(page)).toBeHidden();
      expect(tries).toBe(2);
    });

    test("files over the limit say so before anything is sent", async ({ page }) => {
      await openMail(page, mailV3);
      await openCompose(page);
      await write(page, "Too much");
      await card(page)
        .locator('input[type="file"]')
        .setInputFiles({
          name: "big.bin",
          mimeType: "application/octet-stream",
          buffer: Buffer.alloc(20 * 1024 * 1024 + 1),
        });
      await expect(card(page).getByText(/the limit is 20(\.0)? MB/)).toBeVisible();
      await expect(button(page, "Send")).toBeDisabled();
    });

    test("an Escape that ends an IME composition closes nothing", async ({ page }) => {
      await openMail(page, mailV3);
      await openCompose(page);
      await field(page, "Message").fill("안녕");
      await field(page, "Message").evaluate((el) =>
        el.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true }),
        ),
      );
      await expect(card(page)).toBeVisible();
      await expect(field(page, "Message")).toHaveValue("안녕");
    });

    test("Cancel asks first, and an empty mail closes at once", async ({ page }) => {
      await openMail(page, mailV3);
      await openCompose(page);
      const ask = page.getByRole("dialog", { name: "Discard this draft?" });
      await write(page, "Half written");
      await button(page, "Cancel").click();
      await expect(ask).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(ask).toBeHidden();
      await expect(field(page, "Message")).toHaveValue("Half written");

      await button(page, "Cancel").click();
      await ask.getByRole("button", { name: "Discard" }).click();
      await expect(card(page)).toBeHidden();

      await openCompose(page);
      await expect(field(page, "Message")).toHaveValue("");
      await button(page, "Cancel").click();
      await expect(card(page)).toBeHidden();
      await expect(ask).toBeHidden();
      await expect(page.getByText("Draft kept.")).toHaveCount(0);
    });
  });
}

test("a sent mail does not come back, an undone one does", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await openMail(page, true, (call) => {
    if (call.path === "/api/email/compose") {
      const sendAt = new Date(Date.now() + 20_000).toISOString();
      return { status: 202, body: { held: true, outboxId: "o-1", sendAt, delaySeconds: 20 } };
    }
    if (call.path === "/api/email/outbox/o-1/cancel") {
      return { body: { cancelled: true, outboxId: "o-1" } };
    }
    return undefined;
  });
  await openCompose(page);
  await write(page, "First mail");
  await button(page, "Send").click();
  await expect(card(page)).toBeHidden();

  await openCompose(page);
  await expect(field(page, "Message")).toHaveValue("");
  await field(page, "Message").fill("Second mail");
  // By keyboard: at this width the open card covers the toast's button.
  await page.getByRole("button", { name: "Undo", exact: true }).press("Enter");
  await expect(field(page, "Message")).toHaveValue("First mail");

  // The mail that was open when Undo was pressed is still there after it.
  await button(page, "Cancel").click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await openCompose(page);
  await expect(field(page, "Message")).toHaveValue("Second mail");
});

test("a mail whose send is still running cannot be reopened and sent twice", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  let composed = 0;
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await openMail(page, true, (call) => {
    if (call.path === "/api/email/outbox/o-1/cancel") {
      return { body: { cancelled: true, outboxId: "o-1" } };
    }
    return undefined;
  });
  await page.route("**/api/email/compose", async (route) => {
    composed += 1;
    const id = `o-${composed}`;
    if (composed === 2) await waiting;
    const sendAt = new Date(Date.now() + 20_000).toISOString();
    await route.fulfill({
      status: 202,
      json: { held: true, outboxId: id, sendAt, delaySeconds: 20 },
    });
  });
  await openCompose(page);
  await write(page, "First mail");
  await button(page, "Send").click();
  await expect(card(page)).toBeHidden();
  await openCompose(page);
  await write(page, "Second mail");
  await button(page, "Send").click();
  await expect.poll(() => composed).toBe(2);

  await page.getByRole("button", { name: "Undo", exact: true }).press("Enter");
  await expect(field(page, "Message")).toHaveValue("First mail");
  await button(page, "Cancel").click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await openCompose(page);
  await expect(field(page, "Message")).toHaveValue("");

  // Its reply arriving late leaves the card that is open now alone.
  await field(page, "Message").fill("Third mail");
  release();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  await expect(field(page, "Message")).toHaveValue("Third mail");
});

for (const [name, mailV3] of [
  ["docked card", true],
  ["dialog", false],
] as const) {
  test(`refused while Klorn updates, or its answer lost: the mail stays (${name})`, async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/\[client error\]|status of 50[23]/);
    await page.setViewportSize(DESKTOP);
    let answer = {
      status: 503,
      body: { error: "Klorn is restarting.", code: "RESTARTING" } as object,
    };
    await openMail(page, mailV3, (call) =>
      call.path === "/api/email/compose" ? answer : undefined,
    );
    await openCompose(page);
    await write(page, "Friday works.");
    const send = async () => {
      await button(page, "Send").click();
      if (!mailV3) await confirmSend(page);
    };
    await send();
    await expect(
      card(page).getByText(
        "Klorn is updating. Nothing was sent or changed. Try again in a minute.",
      ),
    ).toBeVisible();
    await expect(field(page, "Message")).toHaveValue("Friday works.");
    await shot(page, `write-restarting-compose-${mailV3 ? "card" : "dialog"}`);

    answer = { status: 502, body: {} };
    await send();
    await expect(card(page).getByText(/^This email may already have been sent/)).toBeVisible();
    await expect(card(page).getByText(/Nothing was sent/)).toHaveCount(0);
    await expect(field(page, "Message")).toHaveValue("Friday works.");

    answer = { status: 200, body: { success: true, messageId: "m-1" } };
    await send();
    await expect(card(page)).toBeHidden();
  });
}
