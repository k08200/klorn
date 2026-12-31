import { expect, type Page, type Route, test } from "@playwright/test";
import { shot, uncovered } from "./support/mail-cleanup";

/**
 * Asking on the People home (founder design v10, picture 4): the answer takes
 * the reply's place and the mail stays open beside it. Asking sends no mail, a
 * reply being written is not lost, and where there is no room the Assistant
 * panel is asked as before. Every API call is mocked, with made-up mail.
 */

const USER = {
  id: "user-1",
  email: "nora@work.example",
  name: "Nora",
  plan: "PRO",
  role: "USER",
  entitled: true,
  googleConnected: true,
  hasAnyMailSource: true,
  unifiedHome: true,
  mailV2: true,
  shellV3: true,
  peopleHome: true,
};
const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const ANSWER =
  "아직 안 왔어요. 견적서를 부탁한 뒤로 김도윤님이 보낸 메일은 없어요.\n\n다시 물어보는 메일을 써 두었어요.";

interface Server {
  questions: { text: string; context?: unknown; conversation: string }[];
  approved: string[];
  /** Times asked for a reminder about the mail. */
  reminders: string[];
  /** The same about a mail the user sent, by its id. */
  sentReminders: string[];
  /** Whether this server takes a reminder on a sent mail. */
  canRemind: boolean;
  mailsSent: number;
  panelV2: boolean;
  fail: boolean;
  /** The account the server says the mail leaves from. */
  fromInbox: string | null;
  /** An answer waits for this. */
  gate: Promise<void>;
}

async function open(page: Page, change: Partial<Server> = {}, language = "ko") {
  const server: Server = {
    questions: [],
    approved: [],
    reminders: [],
    sentReminders: [],
    canRemind: true,
    mailsSent: 0,
    panelV2: true,
    fail: false,
    fromInbox: "naver",
    gate: Promise.resolve(),
    ...change,
  };
  const threads = new Map<string, Record<string, unknown>[]>();
  await page.addInitScript((lang) => {
    localStorage.setItem("klorn-token", "test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language: lang }));
  }, language);
  await page.route(/\/api\//, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const post = request.method() === "POST";
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (pathname === "/api/auth/me") return json({ user: USER });
    if (pathname === "/api/today/needs-you") {
      return json({
        items: [
          {
            id: "pushMail:e1",
            kind: "pushMail",
            sourceId: "e1",
            title: "명함 견적 문의드립니다",
            why: "가격을 물어봤어요",
            from: "최민지 <minji@studio.example>",
            tier: "PUSH",
            inboxAccountId: null,
            inboxLabel: null,
            primaryAction: "reply",
            href: "/email/e1",
            at: at(1),
            overdue: false,
          },
        ],
        needsYouCount: 1,
        incomplete: [],
        generatedAt: at(0),
      });
    }
    if (pathname === "/api/email/waiting-on") {
      return json({
        minDays: 2,
        items: [
          {
            gmailId: "s1",
            threadId: "t1",
            to: "김도윤 <doyun@web.example>",
            subject: "홈페이지 작업 견적서 부탁드립니다",
            sentAt: at(5),
            daysWaiting: 5,
            inbox: "naver",
            ...(server.canRemind && { canRemind: true }),
          },
        ],
      });
    }
    if (pathname === "/api/email/live/s1") {
      return json({
        data: {
          body: "도윤님, 안녕하세요.\n\n말씀 나눈 홈페이지 작업의 견적서를 부탁드립니다. 일정도 함께 알려주시면 좋겠습니다.\n\n감사합니다.",
          snippet: "",
        },
      });
    }
    if (pathname === "/api/email/inboxes") {
      const inbox = (id: string | null, provider: string, label: string, email: string) => ({
        id,
        kind: id ? "linked" : "primary",
        email,
        label,
        provider,
        needsReconnect: false,
        purpose: null,
      });
      return json({
        inboxes: [
          inbox(null, "GOOGLE", "회사 Gmail", USER.email),
          inbox("naver", "NAVER", "네이버 업무", "nora@naver.example"),
        ],
      });
    }
    if (pathname === "/api/email/send") {
      server.mailsSent += 1;
      return json({ success: true });
    }
    if (pathname === "/api/email/e1/later" && post) {
      server.reminders.push(request.postDataJSON().remindAt);
      return json({ success: true });
    }
    if (pathname === "/api/email/sent/s1/later" && post) {
      if (server.fail) return json({ error: "x" }, 500);
      server.sentReminders.push(request.postDataJSON().remindAt);
      return json({ ok: true });
    }
    if (pathname === "/api/email/e1/caution") return json({ emailId: "e1", caution: null });
    if (pathname === "/api/email/e1") {
      return json({
        id: "e1",
        gmailId: "g-e1",
        threadId: null,
        linkedInboxAccountId: null,
        from: "최민지 <minji@studio.example>",
        senderEmail: "minji@studio.example",
        to: USER.email,
        subject: "명함 견적 문의드립니다",
        body: "안녕하세요. 명함 500장 가격과 제작 기간이 궁금합니다.",
        snippet: null,
        date: at(1),
        attachments: [],
      });
    }
    if (pathname === "/api/chat/features") {
      return json({ panelV2: server.panelV2, steps: false, sources: true, draftEdit: true });
    }
    if (pathname === "/api/chat/conversations") {
      if (!post) return json({ conversations: [...threads.keys()].map((id) => ({ id })) });
      const id = `c-${threads.size + 1}`;
      threads.set(id, []);
      return json({ id });
    }
    const talk = /^\/api\/chat\/conversations\/(c-\d)\/(\S+)$/.exec(pathname);
    if (talk?.[2] === "messages") {
      const messages = threads.get(talk[1]) ?? [];
      if (post) {
        const body = request.postDataJSON();
        server.questions.push({ ...body, conversation: talk[1] });
        if (server.fail) return json({ error: "no" }, 500);
        const n = messages.length;
        messages.push({ id: `m${n}`, role: "USER", content: body.text, createdAt: at(0) });
        await server.gate;
        messages.push({
          id: `m${n + 1}`,
          role: "ASSISTANT",
          content: ANSWER,
          metadata: { pendingActionIds: ["a1"] },
          createdAt: at(0),
        });
        return json({ reply: ANSWER });
      }
      return json({ messages: [...messages], turnInFlight: false });
    }
    if (talk?.[2] === "pending-actions") {
      return json({
        actions: [
          {
            id: "a1",
            status: server.approved.length > 0 ? "EXECUTED" : "PENDING",
            toolName: "send_email",
            toolArgs: {
              to: "doyun@web.example",
              subject: "Re: 홈페이지 작업 견적서 부탁드립니다",
              body: "도윤님, 요청드린 견적서 준비되셨을까요? 이번 주 안에 받아볼 수 있을지 알려주시면 감사하겠습니다.",
            },
            result: server.approved.length > 0 ? "sent" : null,
            fromInbox: server.fromInbox,
          },
        ],
      });
    }
    if (pathname.startsWith("/api/chat/pending-actions/")) {
      server.approved.push(pathname);
      return json({ success: true });
    }
    return json({ error: "not mocked" }, 404);
  });
  await page.goto("/today");
  await expect(page.getByTestId("people-face").first()).toBeVisible();
  return server;
}

const talk = (page: Page) => page.getByTestId("people-talk");
const box = (page: Page) => page.locator(".ph-ask-input");
const waitingPerson = (page: Page) =>
  page.getByTestId("people-face").filter({ hasText: "김도윤" }).first();

test("the answer comes beside the mail, with the ready mail; only Send sends it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  let answer = () => {};
  const server = await open(page, {
    gate: new Promise<void>((resolve) => {
      answer = resolve;
    }),
  });
  await waitingPerson(page).click();
  await expect(page.getByText("견적서를 부탁드립니다").first()).toBeVisible();
  await box(page).fill("도윤님 견적서 왔어?");
  await box(page).press("Enter");

  // The question is there at once, the sent mail still beside it.
  await expect(talk(page).getByText("도윤님 견적서 왔어?")).toBeVisible();
  await expect(talk(page).getByRole("status")).toBeVisible();
  await expect(page.locator(".ph-letter")).toContainText("견적서를 부탁드립니다");
  await expect(page.locator("#people-question")).toBeHidden();
  answer();

  const lead = talk(page).getByRole("heading", { name: "아직 안 왔어요" });
  await expect(lead).toBeVisible();
  expect(await lead.evaluate((e) => getComputedStyle(e).fontSize)).toBe("36px");
  await expect(talk(page)).toContainText("김도윤님이 보낸 메일은 없어요");
  await expect(talk(page)).toContainText("견적서 준비되셨을까요?");
  await expect.poll(() => server.questions.length).toBe(1);
  expect(server.questions[0].context).toEqual({ threadId: "t1" });
  expect(server.approved).toEqual([]);
  // Who gets it and which account it leaves from, as the server says it.
  const card = talk(page).locator("article article");
  await expect(card).toContainText("김도윤");
  await expect(card).toContainText("doyun@web.example");
  await expect(card).toContainText("네이버 업무");
  await expect(card).toContainText("nora@naver.example");
  const send = card.getByRole("button", { name: "메일 보내기" });
  expect((await send.boundingBox())?.height).toBeGreaterThanOrEqual(48);
  await shot(page, "people-ask-ko-1600");
  // The whole card, and air before the question bar.
  const cardBox = await card.boundingBox();
  const barBox = await page.locator(".ph-ask").boundingBox();
  if (!cardBox || !barBox) throw new Error("not drawn");
  expect(barBox.y - (cardBox.y + cardBox.height)).toBeGreaterThanOrEqual(8);

  // A follow-up goes to the same conversation.
  await page.getByRole("button", { name: "더 부드럽게 써줘" }).click();
  await expect.poll(() => server.questions.length).toBe(2);
  expect(server.questions[1].conversation).toBe(server.questions[0].conversation);
  await expect(talk(page).getByText("더 부드럽게 써줘")).toBeVisible();
  await expect(talk(page).locator(".ph-question")).toHaveCount(1);
  // The mail, the way back, the new question and its answer are all in view.
  await expect(page.locator(".ph-letter-subject")).toBeInViewport();
  await expect(talk(page).getByRole("button", { name: "뒤로" })).toBeInViewport();
  await expect(talk(page).getByText("더 부드럽게 써줘")).toBeInViewport();
  const backBox = await talk(page).getByRole("button", { name: "뒤로" }).boundingBox();
  const askedBox = await talk(page).getByText("더 부드럽게 써줘").boundingBox();
  expect(askedBox?.y ?? 0).toBeGreaterThanOrEqual((backBox?.y ?? 0) + (backBox?.height ?? 0) + 7);
  await expect(talk(page).locator(".ph-question")).toBeInViewport();
  await shot(page, "people-ask-followup");
  expect(server.mailsSent).toBe(0);
  expect(server.approved).toEqual([]);

  // Back gives the sheet its own content again.
  await talk(page).getByRole("button", { name: "뒤로" }).click();
  await expect(talk(page)).toHaveCount(0);
  await expect(page.locator("#people-question")).toBeVisible();
});

for (const [width, height] of [
  [1600, 900],
  [1366, 768],
  [390, 844],
] as const) {
  test(`Send stays in sight under a reply of ten lines at ${width} x ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const server = await open(page);
    await page.getByRole("button", { name: "직접 쓰기" }).click();
    const reply = page.locator(".ph-send-box");
    const buttons = page.locator(".ph-send .ph-actions");
    const send = buttons.getByRole("button", { name: "답장 보내기" });
    for (let line = 1; line <= 10; line += 1) {
      await reply.pressSequentially(`${line}번째 줄이에요.`);
      if (line < 10) await reply.press("Enter");
      await expect(send).toBeInViewport({ ratio: 1 });
    }
    // The line just typed is above the buttons, not behind them.
    await expect
      .poll(async () => {
        const text = await reply.boundingBox();
        const row = await buttons.boundingBox();
        return text && row ? row.y - (text.y + text.height - 12) : -1;
      })
      .toBeGreaterThanOrEqual(0);
    await shot(page, `people-long-reply-${width}`);

    // Back at the first line it is still there, and nothing lies over it.
    await page.locator("#people-question").scrollIntoViewIfNeeded();
    await expect(send).toBeInViewport({ ratio: 1 });
    await shot(page, `people-long-reply-top-${width}`);
    const covered = await send.evaluate((button) => {
      const { left, top, width: w, height: h } = button.getBoundingClientRect();
      return [0.1, 0.5, 0.9].some((part) => {
        const hit = document.elementFromPoint(left + w / 2, top + h * part);
        return !hit || !button.contains(hit);
      });
    });
    expect(covered).toBe(false);

    // The question bar waits under the mail and still takes a question.
    const bar = page.locator(".ph-ask");
    const card = await page.getByTestId("people-send-card").boundingBox();
    const barBox = await bar.boundingBox();
    if (!card || !barBox) throw new Error("not drawn");
    expect(barBox.y).toBeGreaterThanOrEqual(card.y + card.height);
    await bar.scrollIntoViewIfNeeded();
    await expect(bar).toBeInViewport({ ratio: 1 });
    await shot(page, `people-long-reply-end-${width}`);

    await send.click();
    await expect.poll(() => server.mailsSent).toBe(1);
  });
}

test("a reply being written survives a question", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const server = await open(page);
  await page.getByRole("button", { name: "직접 쓰기" }).click();
  const reply = page.locator(".ph-send-box");
  await reply.fill("500장에 6만 원이고 사흘 걸려요.");
  await page.getByRole("button", { name: "짧게 요약해줘" }).click();
  await expect(talk(page)).toBeVisible();
  await expect.poll(() => server.questions.length).toBe(1);
  expect(server.questions[0].context).toEqual({ emailId: "e1" });
  await expect(reply).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(reply).toBeVisible();
  await expect(reply).toHaveValue("500장에 6만 원이고 사흘 걸려요.");

  // Opening the Assistant panel mounts nothing again either.
  await page.keyboard.press("Control+j");
  await expect(page.getByTestId("assistant-panel-slot")).toBeVisible();
  await expect(reply).toHaveValue("500장에 6만 원이고 사흘 걸려요.");
  expect(server.mailsSent).toBe(0);
});

test("an account that could not be found is not shown", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { fromInbox: null });
  await page.getByRole("button", { name: "짧게 요약해줘" }).click();
  const card = talk(page).locator("article article");
  await expect(card.getByRole("button", { name: "메일 보내기" })).toBeVisible();
  await expect(card).not.toContainText("보내는 계정");
  await expect(card).not.toContainText("나갑니다");
});

/** The account of the open mail against the one the server will send from. */
for (const [context, wrong, right, line] of [
  [
    "email",
    "naver",
    "primary",
    "이 메일은 nora@work.example 계정으로 왔는데 nora@naver.example에서 나갑니다.",
  ],
  [
    "thread",
    "primary",
    "naver",
    "앞선 메일은 nora@naver.example에서 보냈는데 이 메일은 nora@work.example에서 나갑니다.",
  ],
] as const) {
  test(`a mail that would leave from another account says so (${context})`, async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const server = await open(page, { fromInbox: wrong });
    const ask = async () => {
      if (context === "thread") await waitingPerson(page).click();
      await box(page).fill("답장 써줘");
      await box(page).press("Enter");
    };
    await ask();
    const card = talk(page).locator("article article");
    const send = card.getByRole("button", { name: "메일 보내기" });
    await expect(card).toContainText(line);
    await expect(send).toHaveAccessibleDescription(line);
    await expect(send).not.toBeFocused();
    await expect.poll(() => server.questions.length).toBe(1);
    expect(server.questions[0]).toMatchObject({
      context: context === "email" ? { emailId: "e1" } : { threadId: "t1" },
    });
    expect(server.approved).toEqual([]);
    await shot(page, `people-ask-other-${context}`);

    // The right account: named, and no line.
    server.fromInbox = right;
    await page.reload();
    await ask();
    await expect(card).toContainText("보내는 계정");
    await expect(card).not.toContainText("나갑니다");
  });
}

/** Every button of the card can be seen whole and pressed: nothing lies over it. */
async function expectButtonsClear(page: Page) {
  const send = page.locator("article .chat-send").last();
  await expect(send).toBeVisible();
  const covered = () =>
    send.evaluate((button) => {
      const row = button.parentElement;
      const wrong: string[] = [];
      for (const b of row?.querySelectorAll("button") ?? []) {
        const r = b.getBoundingClientRect();
        for (const y of [r.top + 2, r.top + r.height / 2, r.bottom - 2]) {
          const at = document.elementFromPoint(r.left + r.width / 2, y);
          if (!at || !b.contains(at)) wrong.push(`${b.textContent}: ${at?.className ?? "outside"}`);
        }
      }
      return wrong;
    });
  await expect.poll(covered).toEqual([]);
  // And it stays so: nothing that comes late moves them away.
  await page.waitForTimeout(400);
  expect(await covered()).toEqual([]);
}

for (const [width, height] of [
  [1600, 900],
  [1280, 720],
  [700, 800],
  [390, 844],
] as const) {
  for (const [name, fromInbox] of [
    ["another account", "naver"],
    ["the same account", "primary"],
  ] as const) {
    test(`the card's buttons are clear at ${width} x ${height}, ${name}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, { fromInbox });
      await page.getByRole("button", { name: "짧게 요약해줘" }).click();
      if (width === 390) {
        // A phone asks on the Assistant's own page, with the words ready.
        await expect(page.getByRole("textbox").last()).toHaveValue("짧게 요약해줘");
        await page.getByRole("button", { name: "보내기", exact: true }).click();
      }
      await expectButtonsClear(page);
      if (width >= 1280) await expect(page.locator(".ph-ask")).toBeInViewport({ ratio: 1 });
      if (width !== 390) {
        const line = page.getByText("에서 나갑니다");
        await expect(line).toHaveCount(name === "another account" ? 1 : 0);
        if (name === "another account") await expect(line).toBeInViewport({ ratio: 1 });
      }
      await shot(page, `people-ask-clear-${width}-${fromInbox}`);
      if (width === 390) return;
      // A second question brings a second card: the newest one's buttons.
      await box(page).fill("더 짧게");
      await box(page).press("Enter");
      await expect(talk(page).locator(".ph-asked")).toHaveCount(2);
      await expectButtonsClear(page);
    });
  }
}

for (const [width, height] of [
  [1600, 900],
  [700, 800],
] as const) {
  test(`the alerts card covers nothing at ${width}`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Notification, "permission", { get: () => "default" });
    });
    await page.setViewportSize({ width, height });
    await open(page);
    const offer = page.getByText("Klorn 알림 켜기");
    await expect(offer).toBeVisible();
    // In the page, above Home; nothing floats over it.
    await expect(page.locator("#main .push-ask")).toBeVisible();
    await shot(page, `people-alerts-${width}`);
    await page.getByRole("button", { name: "직접 쓰기" }).click();
    await expect(offer).toBeHidden();
    await page.getByRole("button", { name: "뒤로" }).click();
    await expect(offer).toBeVisible();
    await page.getByRole("button", { name: "짧게 요약해줘" }).click();
    await expect(talk(page)).toBeVisible();
    await expect(offer).toBeHidden();
  });
}

test("a question that fails says so and is not lost", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { fail: true });
  await box(page).fill("언제까지 답해야 해?");
  await box(page).press("Enter");
  await expect(talk(page).getByRole("alert")).toBeVisible();
  await expect(box(page)).toHaveValue("언제까지 답해야 해?");
});

test("every line of a long question is seen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const server = await open(page);
  const tall = async () => (await box(page).boundingBox())?.height ?? 0;
  const one = await tall();
  expect(one).toBeLessThanOrEqual(46);
  await box(page).click();
  await page.keyboard.type("500장 견적을 물어본 메일이에요.");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("지난번 단가가 얼마였는지 찾아주고,");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("답장도 짧게 써줘.");
  expect(server.questions).toHaveLength(0);
  expect(await tall()).toBeGreaterThanOrEqual(one + 46);
  const hidden = await box(page).evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(hidden).toBeLessThanOrEqual(1);
  await shot(page, "people-ask-lines");
  // Very long: it stops growing and scrolls, so the mail stays in view.
  const words = await box(page).inputValue();
  await box(page).fill(Array(20).fill("한 줄").join("\n"));
  expect(await tall()).toBeLessThanOrEqual(166);
  await box(page).fill(words);
  await box(page).press("Enter");
  await expect.poll(() => server.questions.length).toBe(1);
  await expect(box(page)).toHaveValue("");
  expect(await tall()).toBe(one);
});

test("a suggestion keeps the words being typed", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const server = await open(page);
  await page.getByRole("button", { name: "짧게 요약해줘" }).click();
  await expect(talk(page).getByRole("heading", { name: "아직 안 왔어요" })).toBeVisible();
  await box(page).fill("그리고");
  // While words are typed the button asks them, not a suggestion.
  await expect(page.getByRole("button", { name: "물어보기", exact: true })).toBeVisible();
  await expect.poll(() => server.questions.length).toBe(1);
});

for (const [width, height, theme] of [
  [1000, 720, "light"],
  [700, 800, "dark"],
] as const) {
  test(`fits a window ${width} wide, ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript((value) => localStorage.setItem("klorn-theme", value), theme);
    await page.emulateMedia({ colorScheme: theme });
    await open(page);
    await waitingPerson(page).click();
    await box(page).fill("도윤님 견적서 왔어?");
    await box(page).press("Enter");
    // Too low for the answer's title and the whole card: the card's buttons come first.
    await expectButtonsClear(page);
    const over = await page.locator("#main").evaluate((m) => m.scrollWidth - m.clientWidth);
    expect(over).toBeLessThanOrEqual(1);
    // Only the pane scrolls: the bar on top stays where it was.
    expect(await page.locator("[data-people-home]").evaluate((e) => e.scrollTop)).toBe(0);
    await expect(page.locator(".ph-nav")).toBeInViewport({ ratio: 1 });
    await shot(page, `people-ask-${width}`);
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const composer = (page: Page) => page.locator("#main").getByRole("textbox").last();
  const chip = (page: Page, label: string) =>
    page.locator("#main").getByRole("button", { name: `컨텍스트 제거: ${label}` });

  for (const [who, words, context, subject] of [
    ["who waits", "짧게 요약해줘", { emailId: "e1" }, "명함 견적 문의드립니다"],
    ["you wait for", "김도윤님과 마지막에 무슨 얘기 했지?", { threadId: "t1" }, "홈페이지 작업"],
  ] as const) {
    test(`a suggestion for somebody ${who} arrives with its mail, and is asked once`, async ({
      page,
    }) => {
      const server = await open(page);
      if (who === "you wait for") await waitingPerson(page).tap();
      await page.getByRole("button", { name: words, exact: true }).tap();
      await expect(composer(page)).toHaveValue(words);
      await expect(chip(page, subject)).toBeVisible();
      await shot(page, `people-ask-phone-${who === "who waits" ? "mail" : "thread"}`);
      // The words wait: asking is the user's own tap.
      expect(server.questions).toEqual([]);
      await page.getByRole("button", { name: "보내기", exact: true }).tap();
      await expectButtonsClear(page);
      expect(server.questions).toHaveLength(1);
      expect(server.questions[0]).toMatchObject({ text: words, context });
      await expect(composer(page)).toHaveValue("");
      await page.goBack();
      await expect(page.locator(".ph-ask-main")).toBeVisible();
      expect(server.questions).toHaveLength(1);
    });
  }

  test("every way into the Assistant brings the open mail, and it can be taken away", async ({
    page,
  }) => {
    const server = await open(page);
    const all = page.locator(".ph-ask-chip");
    await expect(all).toHaveCount(2);
    const second = (await all.nth(1).textContent()) ?? "";
    await all.nth(1).tap();
    await expect(composer(page)).toHaveValue(second);
    await page.goBack();
    // Without a suggestion: the mail alone, and the untouched words are gone.
    await page.locator(".ph-ask-main").tap();
    await expect(chip(page, "명함 견적 문의드립니다")).toBeVisible();
    await expect(composer(page)).toHaveValue("");
    await chip(page, "명함 견적 문의드립니다").tap();
    await composer(page).fill("내일 일정 알려줘");
    await page.getByRole("button", { name: "보내기", exact: true }).tap();
    await expect.poll(() => server.questions.length).toBe(1);
    expect(server.questions[0].context).toBeUndefined();
  });
});

test("without the new panel, and on a phone, the Assistant is asked as before", async ({
  page,
}) => {
  const server = await open(page, { panelV2: false });
  await expect(box(page)).toHaveCount(0);
  await expect(page.locator(".ph-ask-main")).toBeVisible();
  server.panelV2 = true;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator(".ph-ask-main")).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  expect(server.questions).toEqual([]);
});

for (const [language, now, ask, chip, due] of [
  [
    "ko",
    new Date(2026, 11, 23, 11, 20),
    "이거 급해?",
    "금요일에 다시 알려줘",
    new Date(2026, 11, 25, 9),
  ],
  [
    "en",
    new Date(2026, 11, 25, 11, 20),
    "Urgent?",
    "Remind me on Monday",
    new Date(2026, 11, 28, 9),
  ],
] as const) {
  test(`beside an answer, one click sets the reminder, ${language}`, async ({ page }) => {
    await page.clock.setFixedTime(now);
    await page.setViewportSize({ width: 1280, height: 800 });
    const server = await open(page, {}, language);
    const remind = page.getByRole("button", { name: chip });
    await expect(box(page)).toBeVisible();
    // Before anything is asked, "Remind me later" is on the sheet itself.
    await expect(remind).toHaveCount(0);
    await box(page).fill(ask);
    await box(page).press("Enter");
    await expect(remind).toBeInViewport({ ratio: 1 });
    await shot(page, `people-ask-remind-${language}`);
    await remind.click();
    await expect.poll(() => server.reminders).toEqual([due.toISOString()]);
    // The mail leaves the strip; nothing was asked for it and nothing was sent.
    await expect(page.getByTestId("people-face").filter({ hasText: "최민지" })).toHaveCount(0);
    expect(server.questions).toHaveLength(1);
    expect(server.mailsSent).toBe(0);
  });
}

for (const [language, width, ask, chip] of [
  ["ko", 1280, "답이 왔어?", "금요일에 다시 알려줘"],
  ["en", 1280, "Any answer?", "Remind me on Friday"],
] as const) {
  test(`someone you wait for: one click sets the reminder, ${language}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(2026, 11, 23, 11, 20));
    await page.setViewportSize({ width, height: 800 });
    const server = await open(page, {}, language);
    const face = page.getByTestId("people-face").filter({ hasText: "김도윤" });
    await face.click();
    const remind = page.getByRole("button", { name: chip });
    await expect(box(page)).toBeVisible();
    await expect(remind).toHaveCount(0);
    await box(page).fill(ask);
    await box(page).press("Enter");
    await expect(remind).toBeInViewport({ ratio: 1 });
    await shot(page, `people-ask-remind-sent-${language}`);
    await remind.click();
    await expect
      .poll(() => server.sentReminders)
      .toEqual([new Date(2026, 11, 25, 9).toISOString()]);
    // They still have not answered, so they stay; nothing was sent.
    await expect(face).toBeVisible();
    expect(server.reminders).toEqual([]);
    expect(server.mailsSent).toBe(0);
  });
}

test("no reminder on a sent mail when the server does not offer it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { canRemind: false });
  await page.getByTestId("people-face").filter({ hasText: "김도윤" }).click();
  await box(page).fill("답이 왔어?");
  await box(page).press("Enter");
  await expect(talk(page)).toContainText("아직 안 왔어요");
  // Said once the answer is there: the button would stand by now.
  await expect(page.getByRole("status").filter({ hasText: "답변 완료" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /다시 알려줘/ })).toHaveCount(0);
});

test("the reminder of a sent mail opens the person it waits for", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await page.goto("/today?waiting=s1");
  await expect(page.getByTestId("people-face").filter({ hasText: "김도윤" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page).toHaveURL(/\/today$/);
  // Answered since: Home opens as always.
  await page.goto("/today?waiting=gone");
  await expect(page.getByTestId("people-home")).toBeVisible();
});

test("the reminder opens its person also when both lists arrive at once", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    const lists = ["/api/today/needs-you", "/api/email/waiting-on"];
    const asked = new Map<string, () => void>();
    let both = false;
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const list = lists.find((path) => url.includes(path));
      if (!list || both) return real(input, init);
      const answer = await real(input, init);
      const text = await answer.text();
      await new Promise<void>((go) => {
        asked.set(list, go);
        if (asked.size < lists.length) return;
        both = true;
        for (const each of asked.values()) each();
      });
      return new Response(text, { status: answer.status, headers: answer.headers });
    };
  });
  await open(page);
  await page.goto("/today?waiting=s1");
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByTestId("people-face").filter({ hasText: "김도윤" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

// ── A file of the app that cannot be loaded (src/lib/missing-files.ts) ──

const missingLine = (page: Page) => page.locator("#klorn-missing-files");
const askForGoneFile = (page: Page) =>
  page.evaluate(() => {
    const script = document.createElement("script");
    script.src = "/_next/static/chunks/0000-gone.js";
    document.head.append(script);
  });
async function markPage(page: Page) {
  await page.evaluate(() => {
    (window as { __same?: boolean }).__same = true;
  });
}
const samePage = (page: Page) =>
  page.evaluate(() => (window as { __same?: boolean }).__same === true);

for (const [width, height] of [
  [1600, 900],
  [390, 844],
] as const) {
  test(`a missing file never costs a reply being written at ${width}`, async ({ page }) => {
    // Also in a window older than the release: the site serves another build.
    await page.route("**/build-mark.json*", (route) =>
      route.fulfill({ json: { build: "feedfacefeedface" } }),
    );
    await page.setViewportSize({ width, height });
    const server = await open(page);
    await markPage(page);
    await page.getByRole("button", { name: "직접 쓰기" }).click();
    const reply = page.locator(".ph-send-box");
    await reply.fill("500장에 6만 원이고 사흘 걸려요.");
    await askForGoneFile(page);
    // One button for one thing: the line steps aside while the update card stands.
    const card = page.locator("[data-update-card]");
    await expect(card).toBeVisible();
    await expect(missingLine(page)).toHaveCount(1, { timeout: 10_000 });
    await expect(missingLine(page)).toBeHidden();
    await shot(page, `missing-files-one-notice-${width}`);
    await card.getByRole("button", { name: "나중에" }).click();
    await expect(missingLine(page)).toBeVisible();
    expect(await samePage(page)).toBe(true);
    await expect(reply).toHaveValue("500장에 6만 원이고 사흘 걸려요.");
    const send = page.locator(".ph-send .ph-primary");
    await expect(send).toBeInViewport({ ratio: 1 });
    await send.click({ trial: true });
    await shot(page, `missing-files-draft-${width}`);

    // The words are named before the button lets them go.
    const reload = missingLine(page).getByRole("button", { name: "다시 불러오기" });
    await reload.click();
    await expect(missingLine(page)).toContainText("아직 보내지 않은 글이나 닫아 둔 메일이 있어요");
    expect(await samePage(page)).toBe(true);
    await expect(reply).toHaveValue("500장에 6만 원이고 사흘 걸려요.");
    await shot(page, `missing-files-draft-warned-${width}`);
    await reload.click();
    await expect.poll(() => samePage(page).catch(() => true)).toBe(false);
    expect(server.mailsSent).toBe(0);
  });
}

test.describe("the update card on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("stands clear of Send and Back while a reply is written, and a tap sends", async ({
    page,
  }) => {
    await page.route("**/build-mark.json*", (route) =>
      route.fulfill({ json: { build: "feedfacefeedface" } }),
    );
    const server = await open(page);
    const card = page.locator("[data-update-card]");
    await expect(card).toBeVisible();
    // Nothing is written yet: it stands above the bar, as on every page.
    expect((await card.boundingBox())?.y).toBeGreaterThan(600);
    await page.getByRole("button", { name: "직접 쓰기" }).tap();
    await page.locator(".ph-send-box").fill("500장에 6만 원이고 사흘 걸려요.");
    await expect.poll(async () => (await card.boundingBox())?.y).toBeLessThan(40);
    await expect(card).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "뒤로", exact: true }).tap({ trial: true });
    await shot(page, "update-card-phone-reply");
    await page.locator(".ph-send .ph-primary").tap();
    await expect.poll(() => server.mailsSent).toBe(1);
  });
});

test("a missing file waits for a draft kept while another person is open", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await markPage(page);
  await page.getByRole("button", { name: "직접 쓰기" }).click();
  await page.locator(".ph-send-box").fill("500장에 6만 원이고 사흘 걸려요.");
  await waitingPerson(page).click();
  await expect(page.locator(".ph-send-box")).toHaveCount(0);
  await askForGoneFile(page);
  await expect(missingLine(page)).toBeVisible({ timeout: 10_000 });
  expect(await samePage(page)).toBe(true);
  // No field shows the words now, and the button still names them first.
  await missingLine(page).getByRole("button").click();
  await expect(missingLine(page)).toContainText("닫아 둔 메일");
  expect(await samePage(page)).toBe(true);
  await page.getByTestId("people-face").filter({ hasText: "최민지" }).first().click();
  await expect(page.locator(".ph-send-box")).toHaveValue("500장에 6만 원이고 사흘 걸려요.");
});

test("a missing file never interrupts what is being sent", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await markPage(page);
  // Nothing typed: one press, and the server takes its time.
  let answered = () => {};
  const answer = new Promise<void>((resolve) => {
    answered = resolve;
  });
  let asked = 0;
  await page.route("**/api/email/e1/later", async (route) => {
    asked += 1;
    await answer;
    return route.fulfill({ json: { success: true } });
  });
  await page.locator(".ph-actions-quiet button[aria-expanded]").click();
  await page.locator(".ph-later button").first().click();
  await expect.poll(() => asked).toBe(1);
  await askForGoneFile(page);
  await expect(missingLine(page)).toBeVisible({ timeout: 10_000 });
  expect(await samePage(page)).toBe(true);
  answered();
});

/** The API refuses a write in its last seconds; its own words are English. */
const RESTARTING = {
  status: 503,
  json: { error: "Klorn is restarting. Nothing was sent or changed.", code: "RESTARTING" },
};
const UPDATING = {
  ko: "Klorn을 업데이트하는 중이에요. 아무것도 보내거나 바꾸지 않았어요. 1분 뒤 다시 해 주세요.",
  en: "Klorn is updating. Nothing was sent or changed. Try again in a minute.",
  zh: "Klorn 正在更新。没有发送或更改任何内容。请一分钟后再试。",
} as const;

for (const language of ["ko", "en", "zh"] as const) {
  test(`a reply refused while Klorn updates: own words, text kept, ${language}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const server = await open(page, {}, language);
    let refuse = true;
    await page.route("**/api/email/send", (route) =>
      refuse ? route.fulfill(RESTARTING) : route.fallback(),
    );
    const write = { ko: "직접 쓰기", en: "Write my own", zh: "自己写" }[language];
    await page.getByRole("button", { name: write }).click();
    const reply = page.locator(".ph-send-box");
    await reply.fill("500장에 6만 원이에요.");
    const send = page.locator(".ph-send .ph-primary");
    await send.click();
    await expect(page.getByText(UPDATING[language])).toBeVisible();
    await expect(page.getByText(/restarting/)).toHaveCount(0);
    await expect(reply).toHaveValue("500장에 6만 원이에요.");
    await shot(page, `write-restarting-${language}`);
    expect(server.mailsSent).toBe(0);
    refuse = false;
    await send.click();
    await expect.poll(() => server.mailsSent).toBe(1);
  });
}

for (const [name, lose] of [
  ["a 502", (route: Route) => route.fulfill({ status: 502, body: "" })],
  ["a lost connection", (route: Route) => route.abort("connectionreset")],
] as const) {
  test(`a reply whose answer was lost is never called unsent: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page);
    await page.route("**/api/email/send", lose);
    await page.getByRole("button", { name: "직접 쓰기" }).click();
    const reply = page.locator(".ph-send-box");
    await reply.fill("500장에 6만 원이에요.");
    await page.locator(".ph-send .ph-primary").click();
    await expect(page.getByText(/^메일이 이미 나갔을 수 있어요/)).toBeVisible();
    await expect(page.getByText(/보내지 않았어요|서버에 연결하지/)).toHaveCount(0);
    await expect(reply).toHaveValue("500장에 6만 원이에요.");
    if (name === "a 502") await shot(page, "write-answer-lost-ko");
  });
}

for (const [language, size] of [
  ["ko", { width: 1280, height: 800 }],
  ["en", { width: 390, height: 844 }],
] as const) {
  test(`a reply with no answer yet says that it waits, and leaves once, ${language}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const server = await open(page, {}, language);
    let answered = () => {};
    const answer = new Promise<void>((resolve) => {
      answered = resolve;
    });
    let asked = 0;
    await page.route("**/api/email/send", async (route) => {
      asked += 1;
      await answer;
      return route.fallback();
    });
    await page
      .getByRole("button", { name: { ko: "직접 쓰기", en: "Write my own" }[language] })
      .click();
    await page.locator(".ph-send-box").fill("500장에 6만 원이에요.");
    const send = page.locator(".ph-send .ph-primary");
    await send.click();
    const line = page.getByText(
      {
        ko: "아직 답을 기다리고 있어요. Klorn이 업데이트 중일 수 있어요. 이 창을 닫지 말아 주세요.",
        en: "Still waiting for an answer. Klorn may be updating. Please keep this window open.",
      }[language],
    );
    await page.waitForTimeout(3_000);
    await expect(line).toHaveCount(0);
    await expect(line).toBeVisible({ timeout: 6_000 });
    await expect(line).toBeInViewport({ ratio: 1 });
    await expect.poll(() => uncovered(line)).toBe(true);
    await expect(send).toBeDisabled();
    await shot(page, `send-waits-home-${language}`);
    answered();
    await expect.poll(() => server.mailsSent).toBe(1);
    await expect(line).toHaveCount(0);
    expect(asked).toBe(1);
  });
}
