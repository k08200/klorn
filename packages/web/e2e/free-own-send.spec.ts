import { expect, type Page, test } from "@playwright/test";

/**
 * A Free user and the mail they write themselves. The server says who may send
 * (`canSendOwnMail`): with it, Home, a mail, a new mail and Forward send with no
 * Pro notice in the way; when it says no, the notice stands there before a word
 * is written. A server that does not say yet is met as before. A full day (429)
 * is said in words and the text stays. Every API call is mocked.
 */

const PRO = {
  id: "user-1",
  email: "jiwoo@example.com",
  name: "Jiwoo Han",
  plan: "PRO",
  role: "USER",
  entitled: true,
  canSendOwnMail: true,
  timezone: "Asia/Seoul",
  timezoneMode: "MANUAL",
  googleConnected: true,
  hasAnyMailSource: true,
  unifiedHome: true,
  mailV2: true,
  mailV3: true,
  shellV3: true,
  peopleHome: true,
  webForward: true,
};
const FREE_OPEN = { ...PRO, plan: "FREE", entitled: false };
const FREE_CLOSED = { ...FREE_OPEN, canSendOwnMail: false };
/** What a server from before this says of a Free user. */
const FREE_OLD_SERVER = { ...FREE_OPEN, canSendOwnMail: undefined };
type User = Omit<typeof PRO, "canSendOwnMail"> & { canSendOwnMail?: boolean };

const MAIL = {
  id: "e-1",
  gmailId: "g-1",
  threadId: null,
  linkedInboxAccountId: null,
  senderEmail: "dana@example.com",
  trust: null,
  from: "Dana Park <dana@example.com>",
  subject: "Contract renewal",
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
  body: "Could you confirm the terms by Friday?",
  renderHtml: null,
  unsubscribe: null,
  attachments: [],
  canReply: true,
  canForward: true,
};
const FULL = {
  error: "server words",
  code: "FREE_SEND_LIMIT",
  limit: 50,
  opensAt: "2027-01-01T05:04:12.000Z",
};
const SENDS = new Set(["/api/email/send", "/api/email/compose", "/api/email/e-1/forward"]);
const LIMIT_WORDS = {
  en: /50 people in 24 hours.*not sent.*Jan 1, 2:05\sPM/,
  ko: /24시간 동안 50명.*보내지 않았습니다.*1월 1일 오후 2:05/,
  zh: /24 小时内最多可以发送给 50 人.*没有发送.*1月1日 14:05/,
};
type Lang = keyof typeof LIMIT_WORDS;
/** The heading of the shared box, and the one it has for a real fault. */
const LIMIT_TITLE = {
  en: ["You can send again later", "Something went wrong"],
  ko: ["조금 뒤에 다시 보낼 수 있어요", "문제가 발생했습니다"],
  zh: ["稍后可以再次发送", "出了点问题"],
};

async function start(page: Page, user: User, path: string, over = false, lang: Lang = "en") {
  const sent: string[] = [];
  await page.addInitScript((language) => {
    localStorage.setItem("klorn-token", "test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language }));
  }, lang);
  await page.route(/\/api\//, async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (SENDS.has(pathname) && route.request().method() === "POST") {
      sent.push(pathname);
      if (!user.canSendOwnMail) return json({ error: "x", code: "ENTITLEMENT_REQUIRED" }, 403);
      return over ? json(FULL, 429) : json({ success: true, messageId: "m-1" });
    }
    const fixed: Record<string, unknown> = {
      "/api/auth/me": { user },
      "/api/today/needs-you": {
        items: [
          {
            id: "pushMail:e-1",
            kind: "pushMail",
            sourceId: "e-1",
            title: MAIL.subject,
            why: "Asked you a question",
            from: MAIL.from,
            tier: "PUSH",
            inboxAccountId: null,
            inboxLabel: null,
            primaryAction: "reply",
            href: "/email/e-1",
            at: MAIL.date,
            overdue: false,
          },
        ],
        needsYouCount: 1,
        incomplete: [],
        generatedAt: "",
      },
      "/api/email": { emails: [MAIL], source: "gmail", total: 1, unread: 0, page: 1 },
      "/api/email/inboxes": { inboxes: [] },
      "/api/email/e-1": MAIL,
      "/api/email/e-1/caution": { emailId: "e-1", caution: null },
      "/api/email/e-1/answer-choices": { emailId: "e-1", choices: [], highlights: [] },
      "/api/email/e-1/next": { next: null },
      "/api/email/e-1/reader-context": {
        tier: "QUEUE",
        tierReason: null,
        linkedInboxAccountId: null,
        firstContact: false,
        repliedCount: null,
        senderLabel: null,
        newerId: null,
        olderId: null,
      },
      "/api/email/e-1/forward": {
        subject: "Fwd: Contract renewal",
        text: "Text",
        complete: true,
        textHash: "a".repeat(64),
      },
      "/api/notifications": { notifications: [] },
      "/api/notifications/alert-endpoints": { endpoints: [] },
      "/api/chat/conversations": { conversations: [] },
      "/api/chat/pending-actions": { actions: [] },
      "/api/billing/status": {
        plan: user.plan,
        planName: "Free",
        messageCount: 0,
        messageLimit: 0,
        tokenUsage: 0,
        estimatedCost: 0,
        freeOwnSend: user.canSendOwnMail,
      },
    };
    return json(fixed[pathname] ?? {});
  });
  await page.goto(path);
  return sent;
}

/** One way to write: where, the box, the button. Each returns its box, already open. */
interface Way {
  path: string;
  user?: Partial<User>;
  open: (page: Page, lang: Lang) => Promise<{ area: ReturnType<Page["locator"]>; words: string }>;
  send: (page: Page, lang: Lang) => Promise<void>;
}
const SEND = { en: "Send", ko: "보내기", zh: "发送" };
const ASK = { en: "Send this email?", ko: "이 메일을 보낼까요?", zh: "发送这封邮件？" };
const composeForm = async (area: ReturnType<Page["locator"]>) => {
  await area.locator('input[type="email"]').fill("dana@example.com");
  await area.locator('input[type="text"]').fill("Hello");
};

const WAYS: Record<string, Way> = {
  Home: {
    path: "/today",
    open: async (page, lang) => {
      const own = { en: "Write my own", ko: "직접 쓰기", zh: "自己写" }[lang];
      await page.getByRole("button", { name: own }).click();
      return { area: page.getByTestId("people-send-card"), words: "textarea" };
    },
    send: async (page) => page.getByTestId("people-send-card").locator(".ph-primary").click(),
  },
  "a new mail": {
    path: "/email",
    open: async (page, lang) => {
      await openCompose(page, lang);
      return { area: page.getByTestId("compose-v3"), words: "textarea" };
    },
    send: async (page, lang) => {
      await composeForm(page.getByTestId("compose-v3"));
      await page
        .getByTestId("compose-v3")
        .getByRole("button", { name: SEND[lang], exact: true })
        .click();
    },
  },
  "the older new-mail window": {
    path: "/email",
    user: { mailV3: false },
    open: async (page, lang) => {
      await openCompose(page, lang);
      const area = page.getByRole("dialog").filter({ has: page.locator("#compose-to") });
      return { area, words: "textarea" };
    },
    send: async (page, lang) => {
      const dialog = page.getByRole("dialog").filter({ has: page.locator("#compose-to") });
      await composeForm(dialog);
      await dialog.getByRole("button", { name: SEND[lang], exact: true }).click();
      const ask = page.getByRole("dialog", { name: ASK[lang] });
      await ask.getByRole("button", { name: SEND[lang], exact: true }).click();
    },
  },
  Forward: {
    path: "/email/e-1?markRead=false",
    open: async (page, lang) => {
      const name = { en: "Forward", ko: "전달", zh: "转发" }[lang];
      await page.getByRole("button", { name }).first().click();
      return { area: page.getByRole("dialog", { name }), words: "textarea" };
    },
    send: async (page, lang) => {
      const name = { en: "Forward", ko: "전달", zh: "转发" }[lang];
      const sheet = page.getByRole("dialog", { name });
      await sheet.locator("input").first().fill("dana@example.com");
      await sheet.getByRole("button", { name: SEND[lang], exact: true }).click();
    },
  },
};

async function openCompose(page: Page, lang: Lang) {
  const name = { en: "Compose", ko: "메일 쓰기", zh: "写邮件" }[lang];
  await page.getByRole("button", { name }).first().click();
}

const WORDS = "The words I wrote.";
const notice = (area: ReturnType<Page["locator"]>) => area.locator('a[href="/billing"]');

for (const [name, way] of Object.entries(WAYS)) {
  test.describe(name, () => {
    for (const [who, user] of [
      ["Free, open", FREE_OPEN],
      ["Pro", PRO],
    ] as const) {
      test(`${who}: writes and sends with no Pro notice`, async ({ page }) => {
        const sent = await start(page, { ...user, ...way.user }, way.path);
        const { area, words } = await way.open(page, "en");
        await area.locator(words).fill(WORDS);
        await expect(notice(area)).toHaveCount(0);
        await way.send(page, "en");
        await expect.poll(() => sent.length).toBe(1);
        await expect(page.getByText("part of Pro", { exact: false })).toHaveCount(0);
      });
    }

    test("Free, closed: says so before a word is written, and the field says it too", async ({
      page,
    }) => {
      const sent = await start(page, { ...FREE_CLOSED, ...way.user }, way.path);
      const { area } = await way.open(page, "en");
      await expect(area.getByText("Sending mail from Klorn is part of Pro.")).toBeVisible();
      const link = notice(area);
      await expect(link).toHaveCount(1);
      // Once the window has grown to its size: it opens a little smaller.
      await expect.poll(async () => (await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      const described = await area
        .locator("[aria-describedby]")
        .first()
        .getAttribute("aria-describedby");
      await expect(page.locator(`[id="${described}"]`)).toContainText("part of Pro");
      expect(sent).toEqual([]);
    });

    for (const [who, user] of [
      ["Free, closed", FREE_CLOSED],
      ["Free, a server that does not say yet", FREE_OLD_SERVER],
    ] as const) {
      test(`${who}: a refused send says it by the button, and the words stay`, async ({ page }) => {
        const sent = await start(page, { ...user, ...way.user }, way.path);
        const { area, words } = await way.open(page, "en");
        await expect(notice(area)).toHaveCount(user === FREE_CLOSED ? 1 : 0);
        await area.locator(words).fill(WORDS);
        await way.send(page, "en");
        await expect(area.getByText("Sending mail from Klorn is part of Pro.")).toBeInViewport();
        await expect(notice(area)).toHaveCount(1);
        await expect(area.locator(words)).toHaveValue(WORDS);
        expect(sent).toHaveLength(1);
      });
    }

    for (const lang of ["en", "ko", "zh"] as const) {
      test(`Free over the limit (${lang}): the limit and the time are said, the words stay`, async ({
        page,
      }) => {
        const sent = await start(page, { ...FREE_OPEN, ...way.user }, way.path, true, lang);
        const { area, words } = await way.open(page, lang);
        await area.locator(words).fill(WORDS);
        await way.send(page, lang);
        const alert = area.getByRole("alert");
        await expect(alert).toHaveText(LIMIT_WORDS[lang]);
        const [title, fault] = LIMIT_TITLE[lang];
        // Home says it in a plain line, without the box.
        if (name !== "Home") await expect(alert).toContainText(title);
        await expect(alert).not.toContainText(fault);
        await expect(area.locator(words)).toHaveValue(WORDS);
        await expect(notice(area)).toHaveCount(0);
        expect(sent).toHaveLength(1);
      });
    }
  });
}

test.describe("a reply in the reader", () => {
  const reply = async (page: Page) => {
    await page
      .getByRole("button", { name: /^Reply/ })
      .first()
      .click();
    const box = page.locator("#email-reply-body");
    await expect(box).toBeVisible();
    return box;
  };

  test("Free, open: sends; only the drafting button says Pro", async ({ page }) => {
    const sent = await start(page, FREE_OPEN, "/email/e-1?markRead=false");
    const box = await reply(page);
    await expect(page.getByText("Reply drafts you approve and send are part of Pro.")).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "Draft reply · Pro" }).first()).toBeVisible();
    await box.fill(WORDS);
    await page.getByRole("button", { name: "Send this reply" }).click();
    await expect.poll(() => sent).toEqual(["/api/email/send"]);
  });

  test("Free, closed: told before writing", async ({ page }) => {
    await start(page, FREE_CLOSED, "/email/e-1?markRead=false");
    await reply(page);
    await expect(page.getByText("Sending mail from Klorn is part of Pro.")).toBeVisible();
  });

  test("Free, a server that does not say yet: the line of before", async ({ page }) => {
    await start(page, FREE_OLD_SERVER, "/email/e-1?markRead=false");
    await reply(page);
    await expect(
      page.getByText("Reply drafts you approve and send are part of Pro."),
    ).toBeVisible();
  });

  for (const mailV2 of [true, false]) {
    test(`Free over the limit: said, and the words stay (mailV2 ${mailV2})`, async ({ page }) => {
      await start(page, { ...FREE_OPEN, mailV2 }, "/email/e-1?markRead=false", true);
      // The older reader has the reply open.
      const box = mailV2 ? await reply(page) : page.locator("#email-reply-body");
      await box.fill(WORDS);
      await page.getByRole("button", { name: "Send this reply" }).click();
      const alert = page.getByRole("alert").filter({ hasText: LIMIT_WORDS.en }).first();
      await expect(alert).toBeVisible();
      // The newer reader says it without a heading.
      if (!mailV2) await expect(alert).toContainText(LIMIT_TITLE.en[0]);
      await expect(page.getByText(LIMIT_TITLE.en[1])).toHaveCount(0);
      await expect(box).toHaveValue(WORDS);
    });
  }
});

test("Home, Suggest answers on Free: the refusal says that it is Pro", async ({ page }) => {
  await start(page, FREE_OPEN, "/today");
  await page.route("**/api/email/e-1/answer-choices*", (route) =>
    route.fulfill({ status: 403, json: { error: "x", code: "ENTITLEMENT_REQUIRED" } }),
  );
  await expect(page.getByText("Reply drafts you approve and send are part of Pro.")).toHaveCount(0);
  await page.getByRole("button", { name: "Suggest answers" }).click();
  await expect(page.getByText("Reply drafts you approve and send are part of Pro.")).toBeVisible();
  await expect(page.locator('a[href="/billing"]')).toBeVisible();
  // Their own words still go.
  await expect(page.getByRole("button", { name: "Write my own" })).toBeVisible();
});

for (const shellV3 of [false, true]) {
  const where = shellV3 ? "in Settings" : "on its own page";
  test(`the plan list, ${where}: names it under Free only while it is open`, async ({ page }) => {
    const line = page.getByRole("listitem").filter({ hasText: "Send your own mail" });
    const pro = page.getByRole("listitem").filter({ hasText: "Reply drafts you approve and send" });
    await start(page, { ...FREE_OPEN, shellV3 }, "/billing");
    await expect(pro).toHaveCount(1);
    await expect(line).toHaveCount(1);
    await expect(page.getByText("to up to 50 people in 24 hours", { exact: false })).toHaveCount(1);
    for (const user of [FREE_CLOSED, FREE_OLD_SERVER]) {
      await start(page, { ...user, shellV3 }, "/billing");
      await expect(pro).toHaveCount(1);
      await expect(line).toHaveCount(0);
      await expect(page.getByText("50 people", { exact: false })).toHaveCount(0);
    }
  });
}
