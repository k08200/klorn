import { expect, type Page, test } from "@playwright/test";

/**
 * Reply opens an empty box with the cursor in it: from the button, the R key
 * and ?focus=reply, on a desktop and on a phone. Klorn's draft is one click
 * beside it and never takes the place of typed text without a yes. Text stays
 * while another mail is read. Every API call is mocked; the UI runs in English.
 */

const USER = {
  id: "user-1",
  email: "jiwoo@example.com",
  name: "Jiwoo Han",
  plan: "PRO",
  role: "USER",
  googleConnected: true,
  hasAnyMailSource: true,
  unifiedHome: true,
  mailV2: true,
  mailV3: true,
  shellV3: true,
  keyboardTriage: true,
};

const mail = (id: string, subject: string) => ({
  id,
  gmailId: `g-${id}`,
  threadId: null,
  linkedInboxAccountId: null,
  senderEmail: "dana@example.com",
  trust: null,
  from: "Dana Park <dana@example.com>",
  subject,
  tier: "QUEUE",
  tierReason: null,
  to: "jiwoo@example.com",
  cc: null,
  snippet: "Could you confirm the terms",
  date: new Date(Date.now() - 20 * 60_000).toISOString(),
  labels: [],
  isRead: true,
  isStarred: false,
  priority: "NORMAL",
  category: null,
  summary: null,
  keyPoints: [],
  actionItems: [],
  sentiment: null,
  needsReply: false,
  body: "Hello,\n\nCould you confirm the terms by Friday?\n\nThanks, Dana",
  renderHtml: null,
  unsubscribe: null,
  attachments: [],
  canReply: true,
});

const FIRST = mail("e-1", "Contract renewal");
const SECOND = mail("e-2", "Delivery date");
const DRAFT = { to: "dana@example.com", subject: "Re: Contract renewal", body: "Klorn's text." };

interface Options {
  first?: Record<string, unknown>;
  second?: Record<string, unknown>;
  user?: Record<string, unknown>;
  path?: string;
}

async function openMail(page: Page, { first = {}, second = {}, user = {}, path }: Options = {}) {
  let release = () => {};
  const held: { draft: Promise<void> | null } = { draft: null };
  await page.addInitScript(() => {
    localStorage.setItem("klorn-token", "test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language: "en" }));
  });
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const context = (newerId: string | null, olderId: string | null) => ({
      tier: "QUEUE",
      tierReason: null,
      linkedInboxAccountId: null,
      firstContact: false,
      repliedCount: null,
      senderLabel: null,
      newerId,
      olderId,
    });
    const fixed: Record<string, unknown> = {
      "/api/auth/me": { user: { ...USER, ...user } },
      "/api/email": { emails: [FIRST, SECOND], source: "gmail", total: 2, unread: 0, page: 1 },
      "/api/email/inboxes": { inboxes: [] },
      "/api/notifications": { notifications: [] },
      "/api/notifications/alert-endpoints": { endpoints: [] },
      "/api/chat/conversations": { conversations: [] },
      "/api/chat/pending-actions": { actions: [] },
      "/api/email/e-1": { ...FIRST, ...first },
      "/api/email/e-2": { ...SECOND, ...second },
      "/api/email/e-1/reader-context": context(null, "e-2"),
      "/api/email/e-2/reader-context": context("e-1", null),
      "/api/email/e-1/reply-draft": DRAFT,
      "/api/email/send": { sent: true },
    };
    if (pathname === "/api/email/e-1/reply-draft") await held.draft;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(fixed[pathname] ?? {}),
    });
  });
  await page.goto(path ?? "/email/e-1?markRead=false");
  await expect(page.getByRole("heading", { level: 1, name: "Contract renewal" })).toBeVisible();
  return {
    holdDraft: () => {
      held.draft = new Promise((resolve) => {
        release = resolve;
      });
    },
    releaseDraft: () => release(),
  };
}

const body = (page: Page) => page.getByRole("textbox", { name: "Reply text" });
const reply = (page: Page) =>
  page.getByRole("toolbar", { name: "Mail actions" }).getByRole("button", { name: /^Reply/ });
const draftButton = (page: Page) => page.getByRole("button", { name: "Draft reply", exact: true });
const question = (page: Page) => page.getByText("Replace what you wrote?");

/** A picture for the pull request, only when a folder is named. */
async function shot(page: Page, name: string) {
  const folder = process.env.MAIL_CLEANUP_SHOTS_DIR;
  if (!folder) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${folder}/${name}.png` });
}

for (const [name, viewport] of [
  ["1440", { width: 1440, height: 900 }],
  ["1280", { width: 1280, height: 800 }],
  ["390", { width: 390, height: 844 }],
] as const) {
  test.describe(`${name} px wide`, () => {
    test.use({ viewport });

    test("Reply opens an empty box with the cursor in it, and it sends", async ({ page }, info) => {
      await openMail(page);
      await reply(page).click();
      await expect(body(page)).toBeFocused();
      await expect(body(page)).toHaveValue("");
      await expect(body(page)).toBeInViewport({ ratio: 1 });
      // Nothing about Gmail drafts before there is text to save.
      await expect(page.getByRole("button", { name: /Save Gmail draft/ })).toHaveCount(0);
      await shot(page, `reply-${name}`);
      await page.keyboard.type("Friday works.");
      const send = page.getByRole("button", { name: "Send this reply" });
      await expect(send).toBeInViewport();
      const sent = page.waitForRequest((request) => request.url().endsWith("/api/email/send"));
      await send.click();
      expect((await sent).postDataJSON()).toEqual({
        to: "dana@example.com",
        subject: "Re: Contract renewal",
        body: "Friday works.",
        inReplyToEmailId: "e-1",
      });
    });

    test("with an attachment, nothing ticked stands next to Send", async ({ page }) => {
      await openMail(page, {
        first: {
          attachments: [
            {
              id: "a-1",
              filename: "contract.pdf",
              mimeType: "application/pdf",
              size: 184320,
              summary: null,
              textPreview: null,
              keyPoints: [],
              extractedFields: {},
              category: null,
              analysisStatus: "PENDING",
              analysisError: null,
            },
          ],
        },
      });
      await reply(page).click();
      await expect(body(page)).toBeFocused();
      await page.keyboard.type("Friday works.");
      const summary = page.getByRole("checkbox", { name: /attachment analysis brief/ });
      const save = page.getByRole("button", { name: /Save Gmail draft/ });
      const fold = page.getByText("Save as a Gmail draft instead");
      await expect(fold).toBeVisible();
      await expect(page.locator("input[type=checkbox]:visible:checked")).toHaveCount(0);
      await expect(save).toBeHidden();
      await expect(page.getByRole("button", { name: "Send this reply" })).toBeInViewport();
      await shot(page, `ticks-${name}`);
      await fold.click();
      await expect(page.getByText(/for the Gmail draft only/)).toBeVisible();
      await expect(summary).toBeChecked();
      await save.scrollIntoViewIfNeeded();
      await shot(page, `ticks-open-${name}`);
      const saved = page.waitForRequest((request) => request.url().endsWith("/gmail-draft"));
      await save.click();
      expect((await saved).postDataJSON()).toMatchObject({
        body: "Friday works.",
        includeBriefAttachment: true,
      });
    });

    test("?focus=reply puts the cursor in the box", async ({ page }) => {
      await openMail(page, { path: "/email/e-1?markRead=false&focus=reply" });
      await expect(body(page)).toBeFocused();
    });

    test("typed text is replaced by a draft only on a yes", async ({ page }) => {
      await openMail(page);
      await reply(page).click();
      await expect(body(page)).toBeFocused();
      await page.keyboard.type("My own words.");
      // On a phone the reply is a sheet over the mail: back to the mail for the draft.
      if (name === "390") await page.keyboard.press("Escape");
      await draftButton(page).click();
      await expect(question(page)).toBeVisible();
      await page.getByRole("button", { name: "Keep mine" }).click();
      await expect(body(page)).toHaveValue("My own words.");
      if (name === "390") await page.keyboard.press("Escape");
      await draftButton(page).click();
      await page.getByRole("button", { name: "Replace", exact: true }).click();
      await expect(body(page)).toHaveValue(DRAFT.body);
      // Klorn's own untouched text goes without a question.
      await page.getByRole("button", { name: "Regenerate" }).click();
      await expect(question(page)).toHaveCount(0);
    });
  });
}

test.describe("on a desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the R key puts the cursor in the box and types no r", async ({ page }) => {
    await openMail(page);
    await page.keyboard.press("r");
    await expect(body(page)).toBeFocused();
    await expect(body(page)).toHaveValue("");
  });

  test("text typed while Klorn is drafting is asked about", async ({ page }) => {
    const api = await openMail(page);
    api.holdDraft();
    await draftButton(page).click();
    await body(page).click();
    await page.keyboard.type("Never mind, I'll write.");
    api.releaseDraft();
    await expect(question(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(body(page)).toHaveValue("Never mind, I'll write.");
  });

  test("the text is still there after reading another mail", async ({ page }) => {
    await openMail(page);
    await reply(page).click();
    await expect(body(page)).toBeFocused();
    await page.keyboard.type("Half a reply");
    await page
      .getByRole("link", { name: /Delivery date/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Delivery date" })).toBeVisible();
    await expect(body(page)).toHaveValue("");
    await page
      .getByRole("link", { name: /Contract renewal/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Contract renewal" })).toBeVisible();
    await expect(body(page)).toHaveValue("Half a reply");
  });

  test("no connection from the start: the note names it, and the text stays", async ({ page }) => {
    await openMail(page);
    await page.evaluate(() =>
      Object.defineProperty(navigator, "onLine", { get: () => false, configurable: true }),
    );
    await page.route("**/api/email/send", (route) => route.abort());
    await body(page).fill("Friday works.");
    await page.getByRole("button", { name: "Send this reply" }).click();
    await expect(page.getByText(/^Could not reach the server/).first()).toBeVisible();
    await expect(page.getByText(/Check the address and body/)).toHaveCount(0);
    await expect(body(page)).toHaveValue("Friday works.");
  });

  test("an answer that was lost: the mail may have gone, and the text stays", async ({ page }) => {
    await openMail(page);
    await page.route("**/api/email/send", (route) => route.abort());
    await body(page).fill("Friday works.");
    await page.getByRole("button", { name: "Send this reply" }).click();
    await expect(page.getByText(/^This email may already have been sent/).first()).toBeVisible();
    await expect(page.getByText(/^Could not reach the server/)).toHaveCount(0);
    await expect(body(page)).toHaveValue("Friday works.");
  });

  test("files stay with one unsent reply; the other keeps its text and says so", async ({
    page,
  }) => {
    const files = { canAttachToReply: true };
    await openMail(page, { first: files, second: files });
    const pick = (name: string) =>
      page
        .locator('input[type="file"]')
        .setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from("x") });
    const gone = page.getByText(/files you added here were removed/);
    const go = async (subject: string) => {
      await page
        .getByRole("link", { name: new RegExp(subject) })
        .first()
        .click();
      await expect(page.getByRole("heading", { level: 1, name: subject })).toBeVisible();
    };
    await body(page).fill("Terms attached");
    await pick("terms.txt");
    await go("Delivery date");
    await go("Contract renewal");
    await expect(page.getByText("terms.txt")).toBeVisible();
    await go("Delivery date");
    await body(page).fill("Dates attached");
    await pick("dates.txt");
    await go("Contract renewal");
    await expect(body(page)).toHaveValue("Terms attached");
    await expect(page.getByText("terms.txt")).toHaveCount(0);
    await expect(gone).toBeVisible();
    await shot(page, "files-dropped");
    await pick("terms.txt");
    await expect(gone).toHaveCount(0);
    await expect(page.getByText("terms.txt")).toBeVisible();
  });

  test("a mailbox that cannot send says so and has no box", async ({ page }) => {
    await openMail(page, { first: { canReply: false } });
    await expect(page.getByText(/can't send from this mailbox yet/)).toBeVisible();
    await expect(body(page)).toHaveCount(0);
  });

  test("a server that does not say whether the mailbox can send yet: the box is there", async ({
    page,
  }) => {
    await openMail(page, { first: { canReply: undefined } });
    await reply(page).click();
    await expect(body(page)).toBeFocused();
    await page.keyboard.type("Friday works.");
    await expect(page.getByRole("button", { name: "Send this reply" })).toBeEnabled();
  });

  test("one tap changes the draft, in the reply box", async ({ page }) => {
    await openMail(page);
    await expect(page.getByRole("button", { name: "Shorter" })).toHaveCount(0);
    await draftButton(page).click();
    await expect(body(page)).toHaveValue(DRAFT.body);
    const asked = page.waitForRequest((request) => request.url().endsWith("/reply-draft"));
    await page.getByRole("button", { name: "Shorter" }).click();
    expect((await asked).postDataJSON().intent).toMatch(/two or three short sentences/);
  });
});
