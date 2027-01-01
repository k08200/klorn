import type { Page, Route } from "@playwright/test";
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
 * Send or Undo pressed while no API is there. The page is on another address
 * than the API, so the browser asks first (OPTIONS), and the front server keeps
 * that question until the API is back: no refusal, no answer. The screen says
 * that it waits, sends nothing a second time, and at the end believes the answer.
 * Here the request itself is kept, which is the same for the page.
 */

const LINE = {
  en: "Still waiting for an answer. Klorn may be updating. Please keep this window open.",
  ko: "아직 답을 기다리고 있어요. Klorn이 업데이트 중일 수 있어요. 이 창을 닫지 말아 주세요.",
  zh: "仍在等待回应。Klorn 可能正在更新。请不要关闭此窗口。",
};
const UNDO_LINE = {
  en: "Klorn may be updating. Checking whether the send can still be undone.",
  ko: "Klorn이 업데이트 중일 수 있어요. 보내기를 취소할 수 있는지 확인하고 있어요.",
  zh: "Klorn 可能正在更新。正在确认是否还能撤销发送。",
};
const UNKNOWN = /^This email may already have been sent/;

test.use({ serviceWorkers: "block", viewport: DESKTOP });

async function open(page: Page, path: string, lang: Lang = "en", user: object = {}) {
  const mail = {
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
  const me = {
    ...signedInUser(FLAGS_ON),
    mailV3: true,
    keyboardTriage: true,
    webForward: true,
    ...user,
  };
  const box = mailbox([listMail("e-1", "Contract")], (call) => {
    if (call.path === "/api/auth/me") return { body: { user: me } };
    if (call.path === "/api/email/e-1" && call.method === "GET") return { body: mail };
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    if (call.path === "/api/today/needs-you") {
      return { body: { items: [], needsYouCount: 0, incomplete: [], generatedAt: "" } };
    }
    if (call.path === "/api/email/e-1/reader-context") return { body: context };
    if (call.path === "/api/email/e-1/forward") {
      return {
        body: { subject: "Fwd: Contract", text: "Text", complete: true, textHash: "a".repeat(64) },
      };
    }
    return undefined;
  });
  await signIn(page, { flags: FLAGS_ON, lang, handler: box.handler });
  await page.goto(path);
}

/** Keeps every write to `path` until told what to do with it. */
async function keep(page: Page, path: string) {
  const kept: Route[] = [];
  let count = 0;
  await page.route(`**${path}`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    count += 1;
    kept.push(route);
  });
  return {
    count: () => count,
    answer: (json: object, status = 200) => kept.shift()?.fulfill({ status, json }),
    lose: () => kept.shift()?.abort("connectionreset"),
  };
}

const sendIn = (scope: ReturnType<Page["getByRole"]>) =>
  scope.getByRole("button", { name: /^(Send|Sending)/ });

const compose = async (page: Page) => {
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  const card = page.getByRole("dialog", { name: "New message" });
  await card.getByRole("textbox", { name: "Recipient", exact: true }).fill("dana@example.com");
  await card.getByRole("textbox", { name: "Subject", exact: true }).fill("Renewal");
  await card.getByRole("textbox", { name: "Message", exact: true }).fill("Friday works.");
  return card;
};

const WAYS = [
  {
    name: "new mail",
    path: "/email",
    api: "/api/email/compose",
    user: {},
    write: compose,
    ask: false,
  },
  {
    name: "new mail, older dialog",
    path: "/email",
    api: "/api/email/compose",
    user: { mailV3: false },
    write: compose,
    ask: true,
  },
  {
    name: "reply",
    path: "/email/e-1?markRead=false",
    api: "/api/email/send",
    user: {},
    write: async (page: Page) => {
      const text = page.getByRole("textbox", { name: "Reply text" });
      if (!(await text.isVisible())) {
        await page
          .getByRole("toolbar", { name: "Mail actions" })
          .getByRole("button", { name: /^Reply/ })
          .click();
      }
      await text.fill("Friday works.");
      return page.locator("section, [role=dialog]").filter({ has: text }).last();
    },
    ask: false,
  },
  {
    name: "forward",
    path: "/email/e-1?markRead=false",
    api: "/api/email/e-1/forward",
    user: {},
    write: async (page: Page) => {
      await expect(page.getByRole("heading", { level: 1, name: "Contract" })).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Mail actions" })).toBeVisible();
      const forward = page.getByRole("button", { name: "Forward" });
      if (await forward.isVisible()) await forward.click();
      else {
        await page.getByRole("button", { name: "More", exact: true }).first().click();
        await page.getByRole("menuitem", { name: "Forward" }).click();
      }
      const sheet = page.getByRole("dialog", { name: "Forward" });
      await sheet.getByLabel("To", { exact: true }).fill("min@office.example");
      return sheet;
    },
    ask: false,
  },
];

for (const { name, path, api, user, write, ask } of WAYS) {
  for (const viewport of [DESKTOP, PHONE]) {
    test(`${name}: says that it waits, sends once, then goes on, ${viewport.width}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await open(page, path, "en", user);
      const kept = await keep(page, api);
      const scope = await write(page);
      await sendIn(scope).last().click();
      if (ask) {
        await page
          .getByRole("dialog", { name: "Send this email?" })
          .getByRole("button", { name: "Send", exact: true })
          .click();
      }
      await expect.poll(kept.count).toBe(1);
      const line = page.getByText(LINE.en);
      await page.waitForTimeout(3_000);
      await expect(line).toHaveCount(0);
      await expect(line).toBeVisible({ timeout: 6_000 });
      await expect(line).toBeInViewport({ ratio: 1 });
      await expect.poll(() => uncovered(line)).toBe(true);
      await expect(sendIn(scope).last()).toBeDisabled();
      await page.keyboard.press("Control+Enter");
      await shot(page, `send-waits-${name.replace(/\W+/g, "-")}-${viewport.width}`);
      await kept.answer({ success: true, sent: true, messageId: "m-1" });
      await expect(line).toHaveCount(0);
      expect(kept.count()).toBe(1);
      await expect(page.getByText(UNKNOWN)).toHaveCount(0);
    });
  }

  test(`${name}: the wait ends without an answer: look in Sent, the text stays`, async ({
    page,
    consoleGuard,
    browserName,
  }) => {
    consoleGuard.allow(/ERR_CONNECTION_RESET|\[client error\]|Failed to fetch/);
    // Firefox's words for the lost answer, seen where no service worker runs.
    if (browserName === "firefox")
      consoleGuard.allow(
        /remote resource at http:\/\/localhost:3001\/api\/email\/(compose|send|e-1\/forward)\. \(Reason: CORS request did not succeed\)\. Status code: \(null\)/,
      );
    await open(page, path, "en", user);
    const kept = await keep(page, api);
    const scope = await write(page);
    await sendIn(scope).last().click();
    if (ask) {
      await page
        .getByRole("dialog", { name: "Send this email?" })
        .getByRole("button", { name: "Send", exact: true })
        .click();
    }
    await expect(page.getByText(LINE.en)).toBeVisible({ timeout: 9_000 });
    await kept.lose();
    await expect(page.getByText(/may (already )?have been sent/).first()).toBeVisible();
    await expect(page.getByText(LINE.en)).toHaveCount(0);
    await expect(sendIn(scope).last()).toBeEnabled();
    await page.waitForTimeout(1_500);
    expect(kept.count()).toBe(1);
  });
}

for (const [lang, viewport] of [
  ["ko", DESKTOP],
  ["en", PHONE],
  ["zh", PHONE],
] as const) {
  test(`Undo: says that Klorn updates, asks once, then the words are back, ${lang}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await open(page, "/email", lang);
    await page.route("**/api/email/compose", (route) =>
      route.fulfill({
        status: 202,
        json: {
          held: true,
          outboxId: "h-1",
          sendAt: new Date(Date.now() + 8_000).toISOString(),
          delaySeconds: 8,
        },
      }),
    );
    const kept = await keep(page, "/api/email/outbox/h-1/cancel");
    await page
      .getByRole("button", { name: { en: "Compose", ko: "메일 쓰기", zh: "写邮件" }[lang] })
      .first()
      .click();
    const card = page.getByTestId("compose-v3");
    const fields = card.locator("input:not([type=file])");
    await fields.nth(0).fill("someone@example.com");
    await fields.nth(1).fill("Hello");
    await card.locator("textarea").fill("A test message.");
    await card.locator("button").last().click();
    const toast = page.getByTestId("undo-send-toast");
    await toast.getByRole("button").click();
    const line = toast.getByText(UNDO_LINE[lang]);
    await page.waitForTimeout(1_000);
    await expect(line).toHaveCount(0);
    await expect(line).toBeVisible({ timeout: 4_000 });
    await expect(toast.getByRole("button")).toBeDisabled();
    // Past the first undo time nothing is claimed and nothing else is asked.
    await page.waitForTimeout(6_000);
    await expect(line).toBeVisible();
    await shot(page, `undo-waits-${lang}-${viewport.width}`);
    await kept.answer({ cancelled: true });
    await expect(card.locator("textarea")).toHaveValue("A test message.");
    await expect(toast).toBeHidden();
    expect(kept.count()).toBe(1);
  });
}

for (const lang of ["ko", "zh"] as const) {
  test(`the line in ${lang}`, async ({ page }) => {
    await page.setViewportSize(PHONE);
    await open(page, "/email", lang);
    const kept = await keep(page, "/api/email/compose");
    await page
      .getByRole("button", { name: { ko: "메일 쓰기", zh: "写邮件" }[lang] })
      .first()
      .click();
    const card = page.getByTestId("compose-v3");
    const fields = card.locator("input:not([type=file])");
    await fields.nth(0).fill("someone@example.com");
    await fields.nth(1).fill("Hello");
    await card.locator("textarea").fill("A test message.");
    await card.locator("button").last().click();
    await expect(card.getByText(LINE[lang])).toBeVisible({ timeout: 9_000 });
    await shot(page, `send-waits-${lang}`);
    await kept.answer({ success: true });
    await expect(card).toBeHidden();
  });
}

for (const from of ["the update card", "the line for a missing file"] as const) {
  test(`${from} does not cut a send off, however often it is pressed`, async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 404|0000-gone\.js/);
    const card = from === "the update card";
    if (card) {
      await page.route("**/build-mark.json*", (route) =>
        route.fulfill({ json: { build: "feedfacefeedface" } }),
      );
    }
    await open(page, "/email");
    const kept = await keep(page, "/api/email/compose");
    const mail = await compose(page);
    await sendIn(mail).last().click();
    await expect.poll(kept.count).toBe(1);
    await page.evaluate(() => {
      (window as { __same?: boolean }).__same = true;
    });
    const same = () =>
      page.evaluate(() => (window as { __same?: boolean }).__same === true).catch(() => false);
    if (!card) {
      await page.evaluate(() => {
        const script = document.createElement("script");
        script.src = "/_next/static/chunks/0000-gone.js";
        document.head.append(script);
      });
    }
    const asks = card ? page.locator("[data-update-card]") : page.locator("#klorn-missing-files");
    await expect(asks).toBeVisible({ timeout: 15_000 });
    for (let press = 0; press < 3; press += 1) {
      await asks.getByRole("button").first().click();
      await expect(asks.getByText(LINE.en)).toBeVisible();
    }
    await page.waitForTimeout(1_500);
    expect(await same()).toBe(true);
    await kept.answer({ success: true, messageId: "m-1" });
    await expect(mail).toBeHidden();
    await expect(asks.getByText(LINE.en)).toHaveCount(0);
    expect(await same()).toBe(true);
    expect(kept.count()).toBe(1);
    await asks.getByRole("button").first().click();
    await expect.poll(same).toBe(false);
  });
}

test("the drafted reply says that it waits, and sends once", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("klorn-token", "test-token"));
  await open(page, "/email", "en", { smartActions: true });
  await page.route("**/api/briefing/today", (route) =>
    route.fulfill({
      json: {
        briefing: {
          id: "n-1",
          content: "Today's Top 3\n1. Answer Dana",
          createdAt: new Date().toISOString(),
          picks: [{ rank: 1, emailId: "e-1" }],
        },
      },
    }),
  );
  await page.route("**/api/briefing/status", (route) =>
    route.fulfill({
      json: {
        push: { state: "delivered", reason: null },
        automation: { configured: true, enabled: true, briefingTime: "07:00", timezone: "UTC" },
      },
    }),
  );
  await page.route("**/api/briefing/n-1/top-actions/feedback", (route) =>
    route.fulfill({ json: { feedback: {} } }),
  );
  await page.goto("/assistant/briefing");
  await page.route("**/api/smart-actions/emails/e-1/reply-draft", (route) =>
    route.fulfill({
      json: {
        to: "dana@example.com",
        subject: "Re: Contract",
        body: "Friday works.",
        source: "generated",
      },
    }),
  );
  const kept = await keep(page, "/api/smart-actions/emails/e-1/reply");
  const row = page.getByRole("group", { name: "Quick actions for this mail" });
  await row.getByRole("button", { name: "Draft reply" }).click();
  await expect(row.getByLabel("Your reply")).toHaveValue("Friday works.");
  await sendIn(row).click();
  await expect.poll(kept.count).toBe(1);
  await expect(row.getByText(LINE.en)).toBeVisible({ timeout: 9_000 });
  await expect(sendIn(row)).toBeDisabled();
  await shot(page, "send-waits-drafted-reply");
  await kept.answer({ success: true, receipt: { payloadHash: "b".repeat(64) } });
  await expect(row.getByText("Sent.")).toBeVisible();
  await expect(row.getByText(LINE.en)).toHaveCount(0);
  expect(kept.count()).toBe(1);
});

test("Update in the account menu waits for a mail on its way", async ({ page }) => {
  await open(page, "/email", "en", { shellV3: true, peopleHome: true });
  const kept = await keep(page, "/api/email/compose");
  const mail = await compose(page);
  await sendIn(mail).last().click();
  await expect.poll(kept.count).toBe(1);
  await page.evaluate(() => {
    (window as { __same?: boolean }).__same = true;
  });
  const same = () =>
    page.evaluate(() => (window as { __same?: boolean }).__same === true).catch(() => false);
  await page.getByTestId("people-account-menu").click();
  const update = page.getByRole("button", { name: "Update Klorn" });
  const note = page.locator(".ph-menu [role=status]");
  for (let press = 0; press < 3; press += 1) {
    await update.click();
    await expect(note).toHaveText(LINE.en);
  }
  await shot(page, "send-waits-menu-update");
  expect(await same()).toBe(true);
  await kept.answer({ success: true, messageId: "m-1" });
  await expect(note).toBeHidden();
  expect(await same()).toBe(true);
  expect(kept.count()).toBe(1);
});
