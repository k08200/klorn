import type { Page } from "@playwright/test";
import {
  type ApiCall,
  DESKTOP,
  expect,
  FLAGS_ON,
  type Handler,
  listMail,
  mailbox,
  type SignInOptions,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Reply all in the reader, every API call mocked: a reply starts with the sender
 * alone, everyone it would reach is on screen, and exactly the people left ticked
 * are sent.
 */

const PHONE = { width: 390, height: 844 };
const REPLY_ALL = {
  people: [
    { address: "min@partner.example", name: "Min", list: false },
    { address: "team@googlegroups.com", name: null, list: true },
  ],
  noReply: ["no-reply@shop.example"],
  ownLeftOut: true,
  incomplete: false,
};
const CONTEXT = {
  tier: "INFO",
  tierReason: null,
  linkedInboxAccountId: null,
  firstContact: false,
  repliedCount: null,
  senderLabel: null,
  newerId: null,
  olderId: null,
};

async function openReader(
  page: Page,
  replyAll: typeof REPLY_ALL | null,
  extra?: Handler,
  look: Pick<SignInOptions, "lang" | "theme"> = {},
) {
  const mail = {
    ...listMail("e-1", "Contract"),
    threadId: null,
    cc: null,
    body: "Text",
    renderHtml: null,
  };
  const box = mailbox([listMail("e-1", "Contract")], (call: ApiCall) => {
    const own = extra?.(call);
    if (own) return own;
    if (call.path === "/api/auth/me") return { body: { user: signedInUser(FLAGS_ON) } };
    if (call.path === "/api/email/e-1" && call.method === "GET") {
      return { body: { ...mail, unsubscribe: null, attachments: [], replyAll } };
    }
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    if (call.path === "/api/email/e-1/reader-context") return { body: CONTEXT };
    if (call.path === "/api/email/send") return { body: { success: true } };
    return undefined;
  });
  const api = await signIn(page, { ...look, flags: FLAGS_ON, handler: box.handler });
  await page.goto("/email/e-1?markRead=false");
  await expect(page.getByRole("heading", { level: 1, name: "Contract" })).toBeVisible();
  return api;
}

/** The reader's More: in its action row, or on a phone in its top bar. */
async function openMore(page: Page) {
  const row = page.getByRole("toolbar", { name: "Mail actions" });
  const inRow = row.getByRole("button", { name: "More", exact: true });
  const more = page.getByRole("button", { name: "More", exact: true });
  await ((await inRow.isVisible()) ? inRow : more.first()).click();
}

test.describe.configure({ timeout: 90_000 });

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("a mail with nobody else on it offers no choice", async ({ page }) => {
    await openReader(page, null);
    await expect(page.getByRole("radiogroup", { name: "Who gets this reply" })).toHaveCount(0);
    await openMore(page);
    await expect(page.getByRole("menuitem", { name: "Reply all" })).toHaveCount(0);
  });

  test("starts with the sender, shows everyone, and sends to those left ticked", async ({
    page,
  }) => {
    const api = await openReader(page, REPLY_ALL);
    await expect(page.getByRole("radio", { name: "Sender only" })).toBeChecked();
    await openMore(page);
    await page.getByRole("menuitem", { name: "Reply all" }).click();
    await expect(page.getByRole("radio", { name: "Reply all (+2)" })).toBeChecked();
    await expect(page.getByText("3 recipients in total")).toBeVisible();
    await expect(page.getByText(/Mailing list/)).toBeVisible();
    await expect(page.getByText(/no-reply@shop\.example/)).toBeVisible();
    await expect(page.getByRole("button", { name: /Save Gmail draft/ })).toHaveCount(0);

    await page.getByLabel("Reply text").fill("Agreed.");
    const send = page.getByRole("button", { name: "Send this reply" });
    await page.getByLabel("Bcc (optional)").fill("boss@office");
    await expect(page.getByText("Check this address: boss@office")).toBeVisible();
    await expect(send).toBeDisabled();
    await page.getByLabel("Bcc (optional)").fill("boss@office.example");
    await shot(page, "desktop-en-light-reply-all");
    await page.getByRole("checkbox", { name: /team@googlegroups\.com/ }).uncheck();
    await send.click();
    await expect.poll(() => api.writes("/api/email/send").length).toBe(1);
    expect(api.writes("/api/email/send")[0]?.body).toMatchObject({
      body: "Agreed.",
      cc: ["min@partner.example"],
      bcc: ["boss@office.example"],
      inReplyToEmailId: "e-1",
    });
    // The next reply starts with the sender alone again.
    await expect(page.getByRole("radio", { name: "Sender only" })).toBeChecked();
  });

  test("undo brings back the text and the people", async ({ page }) => {
    const api = await openReader(page, REPLY_ALL, (call) => {
      if (call.path === "/api/auth/me") {
        return { body: { user: { ...signedInUser(FLAGS_ON), mailV3: true } } };
      }
      if (call.path === "/api/email/send") {
        const sendAt = new Date(Date.now() + 20_000).toISOString();
        return { status: 202, body: { held: true, outboxId: "h-1", sendAt, delaySeconds: 20 } };
      }
      if (call.path === "/api/email/outbox/h-1/cancel") return { body: { cancelled: true } };
      return undefined;
    });
    await page.getByRole("radio", { name: "Reply all (+2)" }).click();
    await page.getByLabel("Reply text").fill("Agreed.");
    await page.getByLabel("Bcc (optional)").fill("boss@office.example");
    await page.getByRole("checkbox", { name: /team@googlegroups/ }).uncheck();
    await page.getByRole("button", { name: "Send this reply" }).click();
    await expect(page.getByRole("radio", { name: "Sender only" })).toBeChecked();
    await page.getByTestId("undo-send-toast").getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => api.writes("/api/email/outbox/h-1/cancel").length).toBe(1);
    await expect(page.getByLabel("Reply text")).toHaveValue("Agreed.");
    await expect(page.getByLabel("Bcc (optional)")).toHaveValue("boss@office.example");
    await expect(page.getByRole("checkbox", { name: /min@partner/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /team@googlegroups/ })).not.toBeChecked();
  });

  test("back to the sender sends to the sender alone", async ({ page }) => {
    const api = await openReader(page, REPLY_ALL);
    await page.getByRole("radio", { name: "Reply all (+2)" }).click();
    await page.getByLabel("Reply text").fill("Just you.");
    await page.getByLabel("More Cc (optional)").fill("extra@office.example");
    await page.getByRole("radio", { name: "Sender only" }).click();
    await page.getByRole("button", { name: "Send this reply" }).click();
    await expect.poll(() => api.writes("/api/email/send").length).toBe(1);
    const body = api.writes("/api/email/send")[0]?.body as object;
    expect(body).toMatchObject({ body: "Just you." });
    expect(body).not.toHaveProperty("cc");
    expect(body).not.toHaveProperty("bcc");
  });
});

test.describe("phone", () => {
  test.use({ viewport: PHONE });

  test("Reply all in More opens the sheet with everyone shown, nothing past the edge", async ({
    page,
  }) => {
    await openReader(page, REPLY_ALL);
    await openMore(page);
    await page.getByRole("menuitem", { name: "Reply all" }).click();
    await expect(page.getByText("3 recipients in total")).toBeVisible();
    await shot(page, "phone-en-light-reply-all");
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over).toBe(0);
  });

  for (const [lang, theme, reply, all] of [
    ["ko", "dark", "답장", "전체 답장 (+2)"],
    ["zh", "light", "回复", "全部回复 (+2)"],
  ] as const) {
    test(`the choice fits in ${lang}, ${theme}`, async ({ page }) => {
      await openReader(page, REPLY_ALL, undefined, { lang, theme });
      await page.getByRole("button", { name: reply, exact: true }).click();
      await page.getByRole("radio", { name: all }).click();
      await expect(page.getByRole("checkbox")).toHaveCount(2);
      await shot(page, `phone-${lang}-${theme}-reply-all`);
    });
  }
});
