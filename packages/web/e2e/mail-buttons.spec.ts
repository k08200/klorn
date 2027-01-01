import type { Page } from "@playwright/test";
import {
  expect,
  expectTargets,
  FLAGS_ON,
  type Handler,
  horizontalOverflow,
  listMail,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * "답장 초안" and "캘린더에 추가" on an opened mail, for a Free account from the
 * first tap to the end: one way to a draft, both buttons in sight on a phone
 * before Reply is pressed, and no word of Pro on the way. Every API call is mocked.
 */

const FREE = { plan: "FREE", entitled: false, canSendOwnMail: true, smartActions: true };
const SIZES = [
  ["390", { width: 390, height: 844 }],
  ["1280", { width: 1280, height: 800 }],
] as const;
const DRAFT = "네, 1월 8일 오후 3시에 뵙겠습니다.";
const CAP = { error: "server words", code: "DAILY_COST_CAP_FREE" };

interface Options {
  dated?: boolean;
  full?: boolean;
  user?: object;
  path?: string;
}

async function open(
  page: Page,
  viewport: { width: number; height: number },
  { dated = true, full = false, user = {}, path = "/email/e-1?markRead=false" }: Options = {},
) {
  const posts: string[] = [];
  const subject = "1월 8일 미팅";
  const at = new Date().toISOString();
  const mail = {
    ...listMail("e-1", subject),
    from: "민아 <mina@partner.example>",
    senderEmail: "mina@partner.example",
    threadId: null,
    cc: null,
    summary: "1월 8일 오후 3시에 만나자고 합니다.",
    body: "안녕하세요, 1월 8일 오후 3시에 만날 수 있을까요?",
    renderHtml: null,
    unsubscribe: null,
    attachments: [],
    canForward: true,
    canReply: true,
    needsReply: true,
  };
  const handler: Handler = (call) => {
    if (call.method === "POST") posts.push(call.path);
    const fixed: Record<string, unknown> = {
      "/api/auth/me": {
        user: {
          ...signedInUser(FLAGS_ON),
          mailV3: true,
          shellV3: true,
          peopleHome: true,
          unifiedHome: true,
          ...FREE,
          ...user,
        },
      },
      "/api/email": { emails: [mail], source: "gmail", total: 1, unread: 0, page: 1 },
      "/api/email/e-1": mail,
      "/api/email/e-1/next": { next: null },
      "/api/email/e-1/caution": { emailId: "e-1", caution: null },
      "/api/email/e-1/reader-context": {
        tier: "MEETING",
        tierReason: null,
        linkedInboxAccountId: null,
        firstContact: false,
        repliedCount: null,
        senderLabel: null,
        newerId: null,
        olderId: null,
      },
      "/api/today/needs-you": {
        items: [
          {
            id: "pushMail:e-1",
            kind: "pushMail",
            sourceId: "e-1",
            title: subject,
            why: "답을 기다립니다",
            from: mail.from,
            tier: "PUSH",
            inboxAccountId: null,
            inboxLabel: null,
            primaryAction: "reply",
            href: "/email/e-1",
            at: at,
            overdue: false,
          },
        ],
        needsYouCount: 1,
        incomplete: [],
        generatedAt: "",
      },
      "/api/smart-actions/emails/e-1": { event: dated },
      "/api/smart-actions/emails/e-1/event-proposal": {
        proposal: {
          title: "미팅",
          date: "2027-01-08",
          time: "15:00",
          durationMinutes: 60,
          location: null,
          timeZone: "Asia/Seoul",
          quote: "1월 8일 오후 3시에 만날 수 있을까요?",
          question: null,
          existing: [],
        },
      },
      "/api/smart-actions/emails/e-1/event": {
        event: { id: "v-1", title: "미팅", startTime: "", endTime: "" },
        reminderSet: false,
        timeZone: "Asia/Seoul",
      },
      "/api/email/send": { success: true, messageId: "m-1" },
    };
    if (call.path === "/api/email/e-1/reply-draft") {
      if (full) return { status: 429, body: CAP };
      return {
        body: { to: mail.senderEmail, subject: `Re: ${subject}`, body: DRAFT },
      };
    }
    return call.path in fixed ? { body: fixed[call.path] } : undefined;
  };
  await page.setViewportSize(viewport);
  await signIn(page, { flags: FLAGS_ON, lang: "ko", handler });
  await page.goto(path);
  return posts;
}

const draft = (page: Page) => page.getByRole("button", { name: "답장 초안", exact: true });
const calendar = (page: Page) => page.getByRole("button", { name: "캘린더에 추가", exact: true });
const noPro = (page: Page) => expect(page.locator("main").getByText(/\bPro\b/)).toHaveCount(0);

/** In the window, and above the phone's bottom bar: what is drawn at its middle is the button. */
async function inSight(page: Page, button: ReturnType<typeof draft>) {
  await expect(button).toBeInViewport({ ratio: 1 });
  const free = await button.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [box.top + 2, box.bottom - 2].every((y) =>
      el.contains(document.elementFromPoint(box.left + box.width / 2, y)),
    );
  });
  expect(free).toBe(true);
}

for (const [name, viewport] of SIZES) {
  test.describe(`${name} px wide`, () => {
    test.use({ hasTouch: name === "390", serviceWorkers: "block" });

    test("an opened mail: both buttons at once, one way to a draft", async ({ page }) => {
      await open(page, viewport);
      await inSight(page, draft(page));
      await inSight(page, calendar(page));
      if (name === "390")
        await expectTargets(page.getByRole("group", { name: "이 메일 빠른 작업" }));
      await expect(page.getByRole("button", { name: /초안|추천받기/ })).toHaveCount(1);
      await noPro(page);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `buttons-mail-${name}`);
    });

    test("Free: the draft is read, changed and sent", async ({ page }) => {
      const posts = await open(page, viewport);
      await draft(page).click();
      const box = page.locator("#email-reply-body");
      await expect(box).toHaveValue(DRAFT);
      await expect(box).toBeInViewport();
      await shot(page, `buttons-draft-${name}`);
      await page.getByRole("button", { name: "짧게" }).click();
      await expect.poll(() => posts.filter((p) => p.endsWith("/reply-draft")).length).toBe(2);
      await expect(page.getByText(/\bPro\b/)).toHaveCount(0);
      await page.getByRole("button", { name: "이 답장 보내기" }).click();
      await expect.poll(() => posts.includes("/api/email/send")).toBe(true);
    });

    test("Free: the event is saved", async ({ page }) => {
      await open(page, viewport);
      await calendar(page).click();
      await page.getByRole("button", { name: "캘린더에 저장" }).click();
      await expect(page.getByText("2027-01-08 15:00", { exact: false })).toBeVisible();
      await noPro(page);
    });

    test("a mail without a day or a time has no calendar button", async ({ page }) => {
      await open(page, viewport, { dated: false });
      await inSight(page, draft(page));
      await expect(calendar(page)).toHaveCount(0);
    });

    for (const path of ["/email/e-1?markRead=false", "/today"]) {
      test(`the day's AI is used up: it goes on tomorrow (${path})`, async ({
        page,
        consoleGuard,
      }) => {
        consoleGuard.allow(/status of 429/);
        await open(page, viewport, { full: true, path });
        await draft(page).click();
        // Said where the person is: the reply box has the focus by then.
        await expect(page.getByText(/내일 다시 쓸 수 있어요/).last()).toBeInViewport();
        await expect(page.getByText(/잠시 후|server words/)).toHaveCount(0);
        await expect(page.getByText(/\bPro\b/)).toHaveCount(0);
      });
    }

    test("a mail opened from Home: the same two, and the draft is sent", async ({ page }) => {
      const posts = await open(page, viewport, { path: "/today" });
      await expect(draft(page)).toHaveCount(1);
      await draft(page).scrollIntoViewIfNeeded();
      await inSight(page, draft(page));
      await expect(calendar(page)).toBeVisible();
      await noPro(page);
      await shot(page, `buttons-home-${name}`);
      await draft(page).click();
      await expect(page.locator(".ph-send-box")).toHaveValue(DRAFT);
      await page.locator(".ph-send .ph-primary").click();
      await expect.poll(() => posts.includes("/api/email/send")).toBe(true);
      expect(posts.some((p) => p.endsWith("/answer-choices"))).toBe(false);
    });

    test("Home, the person tapped: the draft comes, and no word of Pro", async ({ page }) => {
      const posts = await open(page, viewport, { path: "/today" });
      await page.getByRole("button", { name: /민아/ }).first().click();
      await expect(draft(page)).toHaveClass(/ph-primary/);
      await noPro(page);
      await draft(page).click();
      await expect(page.locator(".ph-send-box")).toHaveValue(DRAFT);
      await noPro(page);
      expect(posts.some((p) => p.endsWith("/answer-choices"))).toBe(false);
    });

    test("Home, no AI left: writing it oneself stands there, as large", async ({
      page,
      consoleGuard,
    }) => {
      consoleGuard.allow(/status of 429/);
      await open(page, viewport, { full: true, path: "/today" });
      const own = page.getByRole("button", { name: "직접 쓰기", exact: true });
      await expect(draft(page)).toHaveClass(/ph-primary/);
      const before = await draft(page).boundingBox();
      await draft(page).click();
      await inSight(page, page.getByText(/내일 다시 쓸 수 있어요/));
      await expect(own).toHaveClass(/ph-primary/);
      const after = await own.boundingBox();
      expect(after?.height).toBe(before?.height);
      if (name === "390") expect(after?.width).toBe(before?.width);
      await inSight(page, own);
      await shot(page, `buttons-home-used-up-${name}`);
      await own.click();
      await page.locator(".ph-send-box").fill("제가 직접 씁니다.");
      await expect(page.locator(".ph-send .ph-primary")).toBeEnabled();
    });
  });
}

test("the older reader has the same one draft button", async ({ page }) => {
  await open(page, SIZES[1][1], { user: { mailV2: false, mailV3: false } });
  await expect(page.getByRole("button", { name: /초안|추천받기/ })).toHaveCount(1);
  await draft(page).click();
  await expect(page.locator("#email-reply-body")).toHaveValue(DRAFT);
});
