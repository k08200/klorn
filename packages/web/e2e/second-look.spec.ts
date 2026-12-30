import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  type Flags,
  type Handler,
  horizontalOverflow,
  type Lang,
  listMail,
  lowestContrast,
  mailbox,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Notes on what a mail says that does not hold when checked
 * (MAIL_SECOND_LOOK_ENABLED), above the text in the reader and on Home. Every API
 * call is mocked, every mail is made up.
 */

const FLAGS = { ...FLAGS_ON, shellV3: true, mailV3: true, peopleHome: true } as unknown as Flags;
const NOW = new Date(2026, 11, 30, 11, 20);
const AT = new Date(2026, 11, 31, 15, 0).toISOString();
const NOTES = [{ kind: "claimsPast" }, { kind: "notInCalendar", at: AT }, { kind: "missingFile" }];

const WORDS: Record<
  Lang,
  { from: string; subject: string; body: string; says: RegExp[]; ask: string; words: string }
> = {
  ko: {
    from: "윤도현",
    subject: "어제 통화한 현수막",
    body: "안녕하세요. 어제 통화한 대로 진행하겠습니다.\n시안을 첨부드립니다. 내일 오후 3시에 뵙겠습니다.",
    says: [/약속했다는데/, /캘린더에 안 보여요: .*오후 3:00/, /첨부했다는 파일을/],
    ask: "파일 다시 부탁하기",
    words: "첨부파일이 보이지 않습니다",
  },
  en: {
    from: "Tess Lane",
    subject: "The banners from our call",
    body: "Hello, following our call yesterday I will go ahead.\nThe draft is attached. See you tomorrow at 3 pm.",
    says: [/Says you agreed/, /Not found in calendar: .*3:00/, /found no attached file/],
    ask: "Ask for the file again",
    words: "does not seem to be attached",
  },
  zh: {
    from: "何敏",
    subject: "昨天电话里说的横幅",
    body: "您好，按照昨天电话里说好的，我们开始制作。\n设计稿见附件。明天下午三点见。",
    says: [/没有找到往来邮件/, /日历里没有找到/, /没有找到对方说的附件/],
    ask: "请对方重发文件",
    words: "好像没有附件",
  },
};

async function open(page: Page, lang: Lang, width: number, path: string, notes: unknown = NOTES) {
  const { from, subject, body } = WORDS[lang];
  const mail = {
    ...listMail("mail-1", subject, {
      from: `${from} <p@mail.example>`,
      senderEmail: "p@mail.example",
    }),
    body,
    threadId: null,
    cc: null,
    renderHtml: null,
    attachments: [],
    canReply: true,
    ...(notes ? { secondLook: notes } : {}),
  };
  const box = mailbox([]);
  const handler: Handler = (call) => {
    if (call.path === "/api/auth/me") {
      return { body: { user: { ...signedInUser(FLAGS), entitled: false } } };
    }
    if (call.path === "/api/today/needs-you") {
      const item = {
        id: "pushMail:mail-1",
        kind: "pushMail",
        sourceId: "mail-1",
        title: subject,
        why: "",
        from: `${from} <p@mail.example>`,
        tier: "PUSH",
        inboxAccountId: null,
        inboxLabel: null,
        primaryAction: "reply",
        href: "/email/mail-1",
        at: NOW.toISOString(),
        overdue: false,
      };
      return { body: { items: [item], needsYouCount: 1, incomplete: [], generatedAt: AT } };
    }
    if (call.path === "/api/email/mail-1") return { body: mail };
    if (call.path === "/api/email/mail-1/caution") {
      return { body: { emailId: "mail-1", caution: null } };
    }
    return box.handler(call);
  };
  await page.clock.setFixedTime(NOW);
  await page.setViewportSize({ width, height: width < 600 ? 844 : 800 });
  await signIn(page, { flags: FLAGS, lang, handler, lane: "ALL" });
  await page.goto(path);
}

for (const lang of ["ko", "en", "zh"] as const) {
  for (const width of [1280, 390]) {
    for (const [name, path] of [
      ["reader", "/email/mail-1"],
      ["home", "/today"],
    ] as const) {
      test(`${name} says what does not hold, ${lang} ${width}`, async ({ page }) => {
        await open(page, lang, width, path);
        const note = page.getByTestId("second-look");
        await expect(note).toBeVisible();
        for (const words of WORDS[lang].says) await expect(note).toContainText(words);
        // One line each, also on the phone.
        for (const line of await note.getByRole("listitem").all()) {
          expect((await line.boundingBox())?.height).toBeLessThanOrEqual(30);
        }
        expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
        expect((await lowestContrast(note)).ratio).toBeGreaterThanOrEqual(4.5);
        await note.scrollIntoViewIfNeeded();
        await shot(page, `second-look-${name}-${lang}-${width}`);
      });
    }
  }
  test(`the words for a missing file wait in the reply, unsent, ${lang}`, async ({ page }) => {
    await open(page, lang, 1280, "/email/mail-1");
    const ask = page.getByRole("button", { name: WORDS[lang].ask });
    expect((await ask.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await ask.click();
    await expect(page.getByRole("textbox").filter({ hasText: WORDS[lang].words })).toBeVisible();
  });
}

for (const lang of ["ko", "en", "zh"] as const) {
  test(`every note is one line on a phone, ${lang}`, async ({ page }) => {
    const rest = [
      { kind: "scamAsk", giftCards: false },
      { kind: "claimsPast" },
      { kind: "notInCalendar", at: AT },
    ];
    await open(page, lang, 390, "/today", rest);
    const lines = page.getByTestId("second-look").getByRole("listitem");
    await expect(lines).toHaveCount(3);
    for (const line of await lines.all()) {
      expect((await line.boundingBox())?.height).toBeLessThanOrEqual(30);
    }
    await shot(page, `second-look-rest-${lang}-390`);
  });
  test(`the gift card note is one line on a phone, ${lang}`, async ({ page }) => {
    await open(page, lang, 390, "/today", [{ kind: "scamAsk", giftCards: true }]);
    const line = page.getByTestId("second-look").getByRole("listitem");
    expect((await line.boundingBox())?.height).toBeLessThanOrEqual(30);
  });
}

for (const [lang, line, own] of [
  ["ko", "확인할 것 3가지", "직접 쓰기"],
  ["en", "3 things to check", "Write my own"],
  ["zh", "有 3 点要核对", null],
] as const) {
  test(`a phone says above the buttons that there is something to check, ${lang}`, async ({
    page,
  }) => {
    await open(page, lang, 390, "/today");
    const pointer = page.getByRole("button", { name: line });
    await expect(pointer).toBeInViewport({ ratio: 1 });
    expect((await pointer.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect((await lowestContrast(pointer)).ratio).toBeGreaterThanOrEqual(4.5);
    await shot(page, `second-look-pointer-${lang}-390`);
    if (own) {
      // No ready-made answer to a claim no mail shows: writing one's own is the main button.
      await expect(page.getByRole("button", { name: own })).toHaveClass(/ph-primary/);
      await expect(page.locator(".ph-actions .ph-primary")).toHaveCount(1);
    }
    await pointer.click();
    await expect(page.getByTestId("second-look")).toBeFocused();
    await expect(page.getByTestId("second-look")).toBeInViewport({ ratio: 1 });
  });
}

test("a wide Home has no such line", async ({ page }) => {
  await open(page, "en", 1280, "/today");
  await expect(page.getByTestId("second-look")).toBeVisible();
  await expect(page.getByTestId("second-look-pointer")).toBeHidden();
});

test("nothing is said when nothing stands out", async ({ page }) => {
  await open(page, "en", 1280, "/email/mail-1", null);
  await expect(page.getByText("following our call yesterday")).toBeVisible();
  await expect(page.getByTestId("second-look")).toHaveCount(0);
});
