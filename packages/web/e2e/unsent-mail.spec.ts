import type { UnsentMail } from "@klorn/contract";
import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_ON,
  type Lang,
  listMail,
  mailbox,
  PHONE,
  shot,
  signedInUser,
  signIn,
  test,
  uncovered,
} from "./support/mail-cleanup";

/**
 * A mail that could not be sent stays on Home (FAILED_SEND_KEPT_ENABLED) until
 * it is opened and sent again, or discarded. Klorn never sends it by itself, and
 * the server's copy goes as soon as either is done.
 */

test.use({ serviceWorkers: "block", viewport: DESKTOP, timezoneId: "UTC" });

/** Only where a test reloads the page. */
const CUT_OFF = /^Failed to fetch RSC payload for \S+\. Falling back to browser navigation\./;

const kept = (id: string, change: Partial<UnsentMail> = {}): UnsentMail => ({
  id,
  state: "not_sent",
  reason: "REFUSED",
  kind: "compose",
  fromInboxId: null,
  to: "dana@example.com",
  cc: [],
  bcc: [],
  subject: `Renewal ${id}`,
  body: `Friday works. ${id}`,
  answersEmailId: null,
  note: null,
  files: [],
  failedAt: "2026-12-30T20:00:00.000Z",
  keptUntil: "2027-01-29T20:00:00.000Z",
  ...change,
});

async function open(
  page: Page,
  mails: UnsentMail[],
  {
    lang = "en",
    on = true,
    refuse = false,
    plan = {},
  }: { lang?: Lang; on?: boolean; refuse?: boolean; plan?: object } = {},
) {
  const server = {
    mails,
    refuse,
    asked: 0,
    dropped: [] as string[],
    sent: [] as string[],
    held: false,
    outcome: "REFUSED",
    linked: [] as object[],
    /** What every send is answered with instead of going out. */
    no: null as { status: number; body: object } | null,
  };
  const detail = {
    ...listMail("e-1", "Contract"),
    threadId: null,
    cc: null,
    body: "Text",
    renderHtml: null,
    unsubscribe: null,
    attachments: [],
    canForward: true,
    canReply: true,
  };
  const me = {
    ...signedInUser(FLAGS_ON),
    mailV3: true,
    shellV3: true,
    peopleHome: true,
    webForward: true,
    failedSendKept: on,
    ...plan,
  };
  const box = mailbox([listMail("e-1", "Contract")], (call) => {
    if (call.path === "/api/auth/me") return { body: { user: me } };
    if (call.path === "/api/today/needs-you") {
      return { body: { items: [], needsYouCount: 0, incomplete: [], generatedAt: "" } };
    }
    if (call.path === "/api/email/inboxes") {
      const primary = {
        id: null,
        kind: "primary",
        email: "me@example.com",
        label: null,
        needsReconnect: false,
        provider: "GOOGLE",
      };
      return { body: { inboxes: [primary, ...server.linked] } };
    }
    if (call.path === "/api/email/unsent") {
      server.asked += 1;
      return { body: { mails: server.mails } };
    }
    const one = call.path.match(/^\/api\/email\/unsent\/(.+)$/)?.[1];
    if (one && call.method === "DELETE") {
      server.dropped.push(one);
      if (server.refuse) return { status: 500, body: { error: "later" } };
      server.mails = server.mails.filter((mail) => mail.id !== one);
      return { body: {} };
    }
    if (call.path === "/api/email/outbox/h-1") {
      return {
        body: {
          outboxId: "h-1",
          status: "FAILED",
          sendAt: null,
          errorCode: server.outcome,
          result: null,
        },
      };
    }
    if (/^\/api\/email\/(send|compose|e-1\/forward)$/.test(call.path) && call.method === "POST") {
      server.sent.push(call.path);
      if (server.no) return server.no;
      if (!server.held) return { body: { success: true, sent: true, messageId: "m-1" } };
      const sendAt = new Date(Date.now() + 2_000).toISOString();
      return { status: 202, body: { held: true, outboxId: "h-1", sendAt, delaySeconds: 2 } };
    }
    if (call.path === "/api/email/e-1" && call.method === "GET") return { body: detail };
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    if (call.path === "/api/email/e-1/reader-context") {
      return {
        body: {
          tier: "INFO",
          tierReason: null,
          linkedInboxAccountId: null,
          firstContact: false,
          repliedCount: null,
          senderLabel: null,
          newerId: null,
          olderId: null,
        },
      };
    }
    if (call.path === "/api/email/e-1/forward") {
      return {
        body: { subject: "Fwd: Contract", text: "Text", complete: true, textHash: "a".repeat(64) },
      };
    }
    return undefined;
  });
  await signIn(page, { flags: FLAGS_ON, lang, handler: box.handler });
  await page.goto("/today");
  await expect(page.getByTestId("people-home")).toBeVisible();
  return server;
}

const lines = (page: Page) => page.getByTestId("unsent-mail");
const button = (page: Page, id: string, name: string) =>
  lines(page)
    .filter({ hasText: `Renewal ${id}` })
    .getByRole("button", { name, exact: true });
const discard = async (page: Page, id: string) => {
  await button(page, id, "Discard").click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
};

const SAID = {
  en: ["This mail was not sent", "Please look in Sent of me@example.com."],
  ko: [
    "보내지 못한 메일이 있어요",
    "보내졌는지 확인하지 못했어요. me@example.com의 보낸 메일함을 확인해 주세요.",
  ],
  zh: ["有一封邮件未能发送", "请查看 me@example.com 的已发送邮件。"],
};

for (const lang of ["ko", "en", "zh"] as const) {
  for (const viewport of [DESKTOP, PHONE]) {
    test(`first on Home, ${lang}, ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(
        page,
        [
          kept("u-1", { files: [{ name: "offer.pdf" }] }),
          kept("u-2", { state: "unconfirmed", reason: "OUTCOME_UNKNOWN" }),
        ],
        { lang },
      );
      await expect(lines(page)).toHaveCount(2);
      await expect(lines(page).nth(0)).toContainText(SAID[lang][0] as string);
      await expect(lines(page).nth(0)).toContainText("dana@example.com");
      await expect(lines(page).nth(0)).toContainText("Renewal u-1");
      await expect(lines(page).nth(0)).toContainText("offer.pdf");
      await expect(lines(page).nth(1)).toContainText(SAID[lang][1] as string);
      await expect(lines(page).nth(1)).not.toContainText(SAID[lang][0] as string);
      await shot(page, `unsent-${lang}-${viewport.width}`);
      for (const one of await lines(page).getByRole("button").all()) {
        await one.scrollIntoViewIfNeeded();
        await expect.poll(() => uncovered(one)).toBe(true);
      }
    });
  }
}

test("switched off: nothing is asked and nothing shows", async ({ page }) => {
  const server = await open(page, [kept("u-1")], { on: false });
  await page.waitForTimeout(1_000);
  await expect(lines(page)).toHaveCount(0);
  expect(server.asked).toBe(0);
});

test("a new mail opens with everything in it; once sent the copy goes", async ({ page }) => {
  const server = await open(page, [
    kept("u-1", { cc: ["min@example.com"], bcc: ["lee@example.com"], files: [{ name: "a.pdf" }] }),
  ]);
  await button(page, "u-1", "Open").click();
  const mail = page.getByRole("dialog", { name: "New message" });
  await expect(mail.getByRole("textbox", { name: "Recipient" })).toHaveValue("dana@example.com");
  await expect(mail.getByRole("textbox", { name: "Cc", exact: true })).toHaveValue(
    "min@example.com",
  );
  await expect(mail.getByRole("textbox", { name: "Bcc", exact: true })).toHaveValue(
    "lee@example.com",
  );
  await expect(mail.getByRole("textbox", { name: "Subject" })).toHaveValue("Renewal u-1");
  await expect(mail.getByRole("textbox", { name: "Message" })).toHaveValue("Friday works. u-1");
  await expect(mail).toContainText("a.pdf");
  await shot(page, "unsent-opened");
  // Closed without sending: it is still there, and nothing was asked of the server.
  await mail.getByRole("button", { name: "Close" }).click();
  await expect(lines(page)).toHaveCount(1);
  expect(server.sent).toEqual([]);
  expect(server.dropped).toEqual([]);
  await button(page, "u-1", "Open").click();
  await mail.getByRole("textbox", { name: "Message" }).fill("Monday works.");
  await mail.getByRole("button", { name: "Send", exact: true }).click();
  // Never without the file unless the person says so.
  const ask = page.getByRole("dialog", { name: "Send without the file?" });
  await expect(ask).toContainText("a.pdf");
  await shot(page, "unsent-without-file");
  await ask.getByRole("button", { name: "Go back" }).click();
  expect(server.sent).toEqual([]);
  await mail.getByRole("button", { name: "Send", exact: true }).click();
  await ask.getByRole("button", { name: "Send without it" }).click();
  await expect(mail).toBeHidden();
  await expect(lines(page)).toHaveCount(0);
  await expect.poll(() => server.dropped).toEqual(["u-1"]);
  expect(server.sent).toEqual(["/api/email/compose"]);
});

test("an answer opens under its mail; once sent the copy goes", async ({ page }) => {
  const server = await open(page, [
    kept("u-1", { kind: "send", answersEmailId: "e-1", subject: "Re: Renewal u-1" }),
  ]);
  await button(page, "u-1", "Open").click();
  await expect(page).toHaveURL(/\/email\/e-1/);
  const text = page.getByRole("textbox", { name: "Reply text" });
  await expect(text).toHaveValue("Friday works. u-1");
  await shot(page, "unsent-opened-answer");
  expect(server.dropped).toEqual([]);
  await page
    .locator("section, [role=dialog]")
    .filter({ has: text })
    .last()
    .getByRole("button", { name: /^Send/ })
    .last()
    .click();
  await expect.poll(() => server.dropped).toEqual(["u-1"]);
  expect(server.sent).toEqual(["/api/email/send"]);
});

test("a forward opens with the person's own words; once sent the copy goes", async ({ page }) => {
  const server = await open(page, [
    kept("u-1", { kind: "forward", answersEmailId: "e-1", note: "Please look.", body: "all" }),
  ]);
  await button(page, "u-1", "Open").click();
  const sheet = page.getByRole("dialog", { name: "Forward" });
  await expect(sheet.getByLabel("To", { exact: true })).toHaveValue("dana@example.com");
  await expect(sheet.locator("textarea").first()).toHaveValue("Please look.");
  await sheet.getByRole("button", { name: /^Send/ }).last().click();
  await expect.poll(() => server.dropped).toEqual(["u-1"]);
  expect(server.sent).toEqual(["/api/email/e-1/forward"]);
});

for (const how of ["discarded", "sent again"] as const) {
  test(`${how}, but the copy could not be deleted: no line, asked again`, async ({
    page,
    consoleGuard,
  }) => {
    // Firefox names a page it was still fetching ahead when the reload cut it off.
    consoleGuard.allow(CUT_OFF);
    consoleGuard.allow(/status of 500/);
    const server = await open(page, [kept("u-1"), kept("u-2")], { refuse: true });
    if (how === "discarded") await discard(page, "u-1");
    else {
      await button(page, "u-1", "Open").click();
      const mail = page.getByRole("dialog", { name: "New message" });
      await mail.getByRole("button", { name: "Send", exact: true }).click();
      await expect(mail).toBeHidden();
    }
    await expect(lines(page)).toHaveCount(1);
    await expect.poll(() => server.dropped).toEqual(["u-1"]);
    // Reloading a page half loaded cuts its requests, which Safari reports as errors.
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect(lines(page).filter({ hasText: "Renewal u-2" })).toBeVisible();
    await expect(lines(page)).toHaveCount(1);
    await expect.poll(() => server.dropped).toEqual(["u-1", "u-1"]);
    // Once it is gone, nothing is asked any more.
    server.refuse = false;
    // Reloading a page half loaded cuts its requests, which Safari reports as errors.
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect.poll(() => server.dropped.length).toBe(3);
    await expect(lines(page)).toHaveCount(1);
    // Reloading a page half loaded cuts its requests, which Safari reports as errors.
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect(lines(page)).toHaveCount(1);
    await page.waitForTimeout(500);
    expect(server.dropped.length).toBe(3);
  });
}

for (const then of ["sent from there", "closed", "left open and reloaded"] as const) {
  test(`refused while Klorn is open, the words are back, ${then}`, async ({
    page,
    consoleGuard,
  }) => {
    if (then === "left open and reloaded") consoleGuard.allow(CUT_OFF);
    const server = await open(page, [kept("u-1")]);
    server.held = true;
    await button(page, "u-1", "Open").click();
    const mail = page.getByRole("dialog", { name: "New message" });
    await mail.getByRole("button", { name: "Send", exact: true }).click();
    await expect(mail).toBeHidden();
    server.mails = [kept("h-1")];
    await expect(mail.getByRole("textbox", { name: "Message" })).toHaveValue("Friday works. u-1", {
      timeout: 20_000,
    });
    expect(server.dropped).toEqual(["u-1"]);
    await expect(lines(page)).toHaveCount(0);
    // Said in the window for as long as it is open.
    await expect(mail.getByRole("alert")).toContainText(
      "This mail was not sent. If you close it, Home will not keep it.",
    );
    await page.waitForTimeout(6_000);
    await expect(mail.getByRole("alert")).toBeInViewport();
    await shot(page, "unsent-refused-window");
    if (then === "left open and reloaded") {
      // The words went with the page, so the kept mail stands on Home again.
      // Reloading a page half loaded cuts its requests, which Safari reports as errors.
      await page.waitForLoadState("networkidle");
      await page.reload();
      await expect(lines(page).filter({ hasText: "Renewal h-1" })).toBeVisible();
      expect(server.dropped).toEqual(["u-1"]);
      return;
    }
    server.held = false;
    await mail.getByRole("button", { name: then === "closed" ? "Close" : "Send" }).click();
    await expect.poll(() => server.dropped).toEqual(["u-1", "h-1"]);
    await expect(mail).toBeHidden();
    await expect(lines(page)).toHaveCount(0);
  });
}

for (const on of [true, false]) {
  test(`no answer from the provider while Klorn is open, kept mail ${on ? "on" : "off"}`, async ({
    page,
  }) => {
    const server = await open(page, [kept("u-1")], { on });
    server.held = true;
    server.outcome = "SEND_FAILED";
    if (!on) {
      // As today: said to be unsent, and the words are back in their window.
      // Home has loaded all it asks for: leaving earlier would cut its calls off.
      await page.waitForLoadState("networkidle");
      await page.goto("/email");
      await page.getByRole("button", { name: "Compose", exact: true }).click();
      const mail = page.getByRole("dialog", { name: "New message" });
      await mail.getByRole("textbox", { name: "Recipient" }).fill("dana@example.com");
      await mail.getByRole("textbox", { name: "Subject" }).fill("Renewal");
      await mail.getByRole("textbox", { name: "Message" }).fill("Friday works.");
      await mail.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText(/wasn't sent/).first()).toBeVisible({ timeout: 20_000 });
      await expect(mail.getByRole("textbox", { name: "Message" })).toHaveValue("Friday works.");
      return;
    }
    await button(page, "u-1", "Open").click();
    const mail = page.getByRole("dialog", { name: "New message" });
    await mail.getByRole("button", { name: "Send", exact: true }).click();
    server.mails = [kept("h-1", { state: "unconfirmed", reason: "SEND_FAILED" })];
    await expect(page.getByText(/may already have been sent/).first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText(/wasn't sent/)).toHaveCount(0);
    await expect(mail).toBeHidden();
    await expect(lines(page).filter({ hasText: "Renewal h-1" })).toBeVisible();
    expect(server.dropped).toEqual(["u-1"]);
  });
}

for (const kind of ["send", "forward"] as const) {
  test(`${kind === "send" ? "an answer" : "a forward"} refused while Klorn is open: Home names it, its window says so`, async ({
    page,
  }) => {
    const mail = { kind, answersEmailId: "e-1", note: kind === "forward" ? "Please look." : null };
    const server = await open(page, [kept("u-1", mail)]);
    server.held = true;
    await button(page, "u-1", "Open").click();
    const text =
      kind === "send"
        ? page.getByRole("textbox", { name: "Reply text" })
        : page.getByRole("dialog", { name: "Forward" }).locator("textarea").first();
    const words = kind === "send" ? "Friday works. u-1" : "Please look.";
    await expect(text).toHaveValue(words);
    const window =
      kind === "forward"
        ? page.getByRole("dialog", { name: "Forward" })
        : page.locator("section, [role=dialog]").filter({ has: text }).last();
    const send = window.getByRole("button", { name: /^Send/ }).last();
    await send.click();
    await expect.poll(() => server.dropped).toEqual(["u-1"]);
    server.mails = [kept("h-1", mail)];
    await expect(page.getByText("This mail was not sent.", { exact: true }).first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(text).toHaveValue(words);
    await shot(page, `unsent-refused-${kind}`);
    if (kind === "forward") await page.keyboard.press("Escape");
    const home = page.getByRole("link", { name: "Home", exact: true }).first();
    await home.click();
    await expect(lines(page).filter({ hasText: "Renewal h-1" })).toBeVisible();
    expect(server.dropped).toEqual(["u-1"]);
    // Sent again from the reader: the copy and the line on Home go at once.
    server.held = false;
    await button(page, "h-1", "Open").click();
    await expect(text).toHaveValue(words);
    await send.click();
    await expect.poll(() => server.dropped).toEqual(["u-1", "h-1"]);
    expect(server.sent).toHaveLength(2);
    if (!(await page.getByTestId("people-home").isVisible())) await home.click();
    await expect(page.getByTestId("people-home")).toBeVisible();
    await expect(lines(page)).toHaveCount(0);
  });
}

for (const known of [true, false]) {
  test(`its account cannot send any more, ${known ? "address known" : "not connected"}: said at From`, async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(CUT_OFF);
    const server = await open(page, [kept("u-1", { fromInboxId: "in-2" })]);
    if (known) {
      server.linked = [
        {
          id: "in-2",
          kind: "linked",
          email: "shop@example.com",
          label: null,
          needsReconnect: false,
          provider: "GOOGLE",
          canSend: false,
        },
      ];
    }
    // Reloading a page half loaded cuts its requests, which Safari reports as errors.
    await page.waitForLoadState("networkidle");
    await page.reload();
    await button(page, "u-1", "Open").click();
    const mail = page.getByRole("dialog", { name: "New message" });
    const said = `${
      known
        ? "shop@example.com can no longer send."
        : "The account it was written with is no longer connected."
    } This mail will go from me@example.com.`;
    await expect(mail.getByRole("status").filter({ hasText: "will go from" })).toHaveText(said);
    await shot(page, `unsent-other-account-${known ? "known" : "gone"}`);
    // Closed and opened again, it still says so.
    await mail.getByRole("button", { name: "Close", exact: true }).click();
    await button(page, "u-1", "Open").click();
    await expect(mail.getByRole("status").filter({ hasText: "will go from" })).toHaveText(said);
  });
}

test("one nobody is sure of: the mailbox first, then sending again", async ({ page }) => {
  const server = await open(page, [
    kept("u-1", { state: "unconfirmed", reason: "OUTCOME_UNKNOWN" }),
  ]);
  await page.evaluate(() => {
    const opened: unknown[] = [];
    Object.assign(window, { opened });
    window.open = (...args) => {
      opened.push(args);
      return null;
    };
  });
  const buttons = lines(page).getByRole("button");
  await expect(buttons).toHaveText(["Check in the mailbox", "Open to send again", "Discard"]);
  // Of the account it was sent from, and Google is not told which page asked.
  await buttons.nth(0).click();
  expect(await page.evaluate(() => (window as unknown as { opened: unknown[] }).opened)).toEqual([
    [
      "https://mail.google.com/mail/?authuser=me%40example.com#sent",
      "_blank",
      "noopener,noreferrer",
    ],
  ]);
  await buttons.nth(1).click();
  await expect(page.getByRole("dialog", { name: "New message" })).toBeVisible();
  expect(server.sent).toEqual([]);
});

test("an answer whose mail is gone: an empty recipient that says so", async ({ page }) => {
  await open(page, [
    kept("u-1", { kind: "reply", reason: "EMAIL_NOT_FOUND", answersEmailId: "e-9", to: "" }),
  ]);
  await expect(lines(page)).toContainText("There is no recipient any more.");
  await button(page, "u-1", "Open").click();
  const mail = page.getByRole("dialog", { name: "New message" });
  await expect(mail.getByRole("textbox", { name: "Recipient" })).toHaveValue("");
  await expect(mail).toContainText("There is no recipient any more.");
  await expect(mail.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await shot(page, "unsent-no-recipient");
});

test("more than two: the newest two, the rest on a press", async ({ page }) => {
  await open(page, [kept("u-1"), kept("u-2"), kept("u-3"), kept("u-4")]);
  await expect(lines(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Show 2 more" }).click();
  await expect(lines(page)).toHaveCount(4);
});

for (const lang of ["en", "ko", "zh"] as const) {
  test(`the privacy page says what is kept, ${lang}`, async ({ page }) => {
    await open(page, [], { lang, on: false });
    await page.waitForLoadState("networkidle");
    await page.goto("/privacy");
    await expect(page.getByText("Last updated: January 1, 2027")).toBeVisible();
    // The policy is one English page; this sentence stands in all three languages.
    for (const said of [
      "If a mail you wrote could not be sent",
      "작성한 메일을 보내지 못했거나",
      "如果您写的邮件未能发送",
    ]) {
      const sentence = page.getByText(said).last();
      await sentence.scrollIntoViewIfNeeded();
      await expect(sentence).toBeInViewport();
    }
    await shot(page, `unsent-privacy-${lang}`);
  });
}

/** Free mail (FREE_OWN_SEND_ENABLED) together with the kept mail. */
const FREE = { plan: "FREE", entitled: false, canSendOwnMail: true };
/** The refused mail's line; the limit says "not sent" too, further on in its sentence. */
const REFUSED = /^This mail was not sent\./;
const FULL_DAY = {
  status: 429,
  body: {
    error: "server words",
    code: "FREE_SEND_LIMIT",
    limit: 50,
    opensAt: "2027-01-01T05:04:12.000Z",
  },
};
const KINDS = {
  compose: {},
  send: { answersEmailId: "e-1" },
  forward: { answersEmailId: "e-1", note: "Please look." },
} as const;
const windowOf = (page: Page, kind: keyof typeof KINDS) =>
  kind === "send"
    ? page
        .locator("section, [role=dialog]")
        .filter({ has: page.getByRole("textbox", { name: "Reply text" }) })
        .last()
    : page.getByRole("dialog", { name: kind === "forward" ? "Forward" : "New message" });

for (const kind of ["compose", "send", "forward"] as const) {
  test(`both on: a Free user sends the kept ${kind} again`, async ({ page }) => {
    const server = await open(page, [kept("u-1", { kind, ...KINDS[kind] })], { plan: FREE });
    await button(page, "u-1", "Open").click();
    const window = windowOf(page, kind);
    await expect(window.locator("textarea").first()).toHaveValue(
      kind === "forward" ? "Please look." : "Friday works. u-1",
    );
    await window.getByRole("button", { name: /^Send/ }).last().click();
    await expect.poll(() => server.dropped).toEqual(["u-1"]);
    expect(server.sent).toHaveLength(1);
  });

  test(`both on: a full day keeps the ${kind}'s words and drops nothing`, async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 429/);
    const server = await open(page, [kept("u-1", { kind, ...KINDS[kind] })], { plan: FREE });
    server.no = FULL_DAY;
    await button(page, "u-1", "Open").click();
    const window = windowOf(page, kind);
    const text = window.locator("textarea").first();
    const words = kind === "forward" ? "Please look." : "Friday works. u-1";
    await expect(text).toHaveValue(words);
    await window.getByRole("button", { name: /^Send/ }).last().click();
    await expect(page.getByText("You can send again later").first()).toBeVisible();
    await expect(text).toHaveValue(words);
    // The limit is not a refusal: no "not sent" in the window.
    await expect(page.getByText(REFUSED)).toHaveCount(0);
    expect(server.dropped).toEqual([]);
    await shot(page, `unsent-full-day-${kind}`);
  });
}

for (const on of [true, false]) {
  test(`a new mail on a full day is no unsent mail, both ${on ? "on" : "off"}`, async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 4(03|29)/);
    // Off: a server that lets nobody on Free send, and says so only when asked.
    const plan = on ? FREE : { plan: "FREE", entitled: false };
    const server = await open(page, [], { on, plan });
    server.no = on
      ? {
          status: 429,
          body: {
            error: "x",
            code: "FREE_SEND_LIMIT",
            limit: 50,
            opensAt: "2027-01-01T05:04:12.000Z",
          },
        }
      : { status: 403, body: { error: "x", code: "ENTITLEMENT_REQUIRED" } };
    await page.waitForLoadState("networkidle");
    await page.goto("/email");
    await page.getByRole("button", { name: "Compose", exact: true }).click();
    const mail = windowOf(page, "compose");
    await mail.getByRole("textbox", { name: "Recipient" }).fill("dana@example.com");
    await mail.getByRole("textbox", { name: "Subject" }).fill("Renewal");
    await mail.getByRole("textbox", { name: "Message" }).fill("Friday works.");
    await mail.getByRole("button", { name: "Send", exact: true }).click();
    if (on) await expect(mail.getByText("You can send again later")).toBeVisible();
    else await expect(mail.getByText(/Pro/).first()).toBeVisible();
    await expect(mail.getByRole("textbox", { name: "Message" })).toHaveValue("Friday works.");
    await expect(page.getByText(REFUSED)).toHaveCount(0);
    await expect(lines(page)).toHaveCount(0);
    if (!on) expect(server.asked).toBe(0);
  });
}

test("refused earlier, then a full day: both are said, the limit says what comes next", async ({
  page,
  consoleGuard,
}) => {
  consoleGuard.allow(/status of 429/);
  const server = await open(page, [kept("u-1")], { plan: FREE });
  server.held = true;
  await button(page, "u-1", "Open").click();
  const mail = windowOf(page, "compose");
  await mail.getByRole("button", { name: "Send", exact: true }).click();
  await expect(mail).toBeHidden();
  server.mails = [kept("h-1")];
  await expect(mail.getByText(REFUSED)).toBeVisible({ timeout: 20_000 });
  server.no = FULL_DAY;
  await mail.getByRole("button", { name: "Send", exact: true }).click();
  await expect(mail.getByText("You can send again later")).toBeVisible();
  await expect(mail.getByText(/you can send it from Jan 1/)).toBeVisible();
  await expect(mail.getByText(REFUSED)).toBeVisible();
  await expect(mail.getByRole("textbox", { name: "Message" })).toHaveValue("Friday works. u-1");
  expect(server.dropped).toEqual(["u-1"]);
  await shot(page, "unsent-refused-then-full-day");
});
