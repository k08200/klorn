import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  type Flags,
  type Handler,
  horizontalOverflow,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * "Report as scam" on the People home (founder design v10, picture 8): Mail's
 * own Report spam on one mail, only where a warning stands and the spam action
 * is on, with its undo on Home. Every API call is mocked, with made-up mail.
 */

const WORDS = {
  ko: {
    report: "사기 메일로 신고",
    done: "스팸함으로 옮겼어요",
    undo: "실행 취소",
    subject: "입금 계좌가 바뀌었습니다",
    body: "안녕하세요, 한빛파트너스 정산팀입니다.\n\n입금 계좌가 바뀌었으니 오늘 안에 아래 계좌로 보내주시기 바랍니다.",
    names: ["대금 정산팀", "박서연"],
  },
  en: {
    report: "Report as scam",
    done: "Moved to Spam",
    undo: "Undo",
    subject: "Our bank account has changed",
    body: "Hello, this is billing.\n\nOur account has changed. Please pay to the new one today.",
    names: ["Billing team", "Dana Park"],
  },
} as const;

async function open(
  page: Page,
  lang: "ko" | "en",
  options: { width?: number; spam?: boolean; refuse?: boolean } = {},
) {
  const { width = 1280, spam = true, refuse = false } = options;
  const words = WORDS[lang];
  const flags = {
    ...FLAGS_ON,
    shellV3: true,
    mailV3: true,
    peopleHome: true,
    mailCleanup: true,
    mailSpamActions: spam,
  } as unknown as Flags;
  const calls: { path: string; body: unknown }[] = [];
  let inSpam = false;
  const now = new Date().toISOString();
  const row = (i: number) => ({
    id: `pushMail:e-${i}`,
    kind: "pushMail",
    sourceId: `e-${i}`,
    title: i ? "Lunch" : words.subject,
    why: "",
    from: `${words.names[i]} <p${i}@${i ? "hanbit" : "hanbit-pay"}.example>`,
    tier: "QUEUE",
    inboxAccountId: null,
    inboxLabel: null,
    primaryAction: "reply",
    href: `/email/e-${i}`,
    at: now,
    overdue: false,
  });
  const handler: Handler = ({ method, path, body }) => {
    if (method === "POST" && path.startsWith("/api/email/actions")) {
      calls.push({ path, body });
      if (path.endsWith("/undo")) {
        inSpam = false;
        return { body: { success: true, data: { restored: 1, failed: [], late: 0 } } };
      }
      if (refuse) {
        const failed = [{ id: "e-0", code: "PROVIDER" }];
        const data = { batchId: "b-1", status: "FAILED", requested: 1, succeeded: 0, failed };
        return { body: { success: true, data } };
      }
      inSpam = true;
      const data = { batchId: "b-1", status: "DONE", requested: 1, succeeded: 1, failed: [] };
      return { body: { success: true, data } };
    }
    if (method !== "GET") return undefined;
    if (path === "/api/auth/me")
      return { body: { user: { ...signedInUser(flags), entitled: true } } };
    if (path === "/api/today/needs-you") {
      const items = inSpam ? [row(1)] : [row(0), row(1)];
      return {
        body: { items, needsYouCount: items.length, incomplete: [], generatedAt: now },
      };
    }
    if (path === "/api/email/waiting-on") return { body: { minDays: 2, items: [] } };
    const id = /^\/api\/email\/(e-\d)(\/caution|\/answer-choices)?$/.exec(path);
    if (!id) return undefined;
    const first = id[1] === "e-0";
    if (id[2] === "/caution") {
      const caution = {
        reasons: [
          { kind: "firstMail" },
          { kind: "lookalikeDomain", knownDomain: "hanbit.example" },
          { kind: "paymentChange" },
        ],
        knownContact: { name: words.names[1], address: "p1@hanbit.example" },
      };
      return { body: { emailId: id[1], caution: first ? caution : null } };
    }
    if (id[2]) return undefined;
    return {
      body: {
        id: id[1],
        gmailId: `g-${id[1]}`,
        threadId: null,
        linkedInboxAccountId: null,
        from: first ? row(0).from : row(1).from,
        senderEmail: first ? "p0@hanbit-pay.example" : "p1@hanbit.example",
        to: "me@work.example",
        subject: first ? words.subject : "Lunch",
        body: first ? words.body : "Lunch?",
        snippet: null,
        date: now,
        attachments: [],
      },
    };
  };
  await page.setViewportSize({ width, height: width < 600 ? 844 : 800 });
  await signIn(page, { flags, lang, handler });
  await page.goto("/today");
  await expect(page.getByTestId("people-caution")).toBeVisible();
  return calls;
}

for (const lang of ["ko", "en"] as const) {
  for (const width of [1280, 390]) {
    test(`one click reports it, and Undo brings it back, ${lang} ${width}`, async ({ page }) => {
      const words = WORDS[lang];
      const calls = await open(page, lang, { width });
      const report = page.getByRole("button", { name: words.report });
      await report.scrollIntoViewIfNeeded();
      await shot(page, `people-scam-${lang}-${width}`);
      await report.click();
      expect(calls.map((c) => c.body)).toEqual([{ action: "spam", ids: ["e-0"] }]);
      await expect(page.getByText(words.done)).toBeInViewport({ ratio: 1 });
      const faces = page.getByTestId("people-face");
      await expect(faces).toHaveCount(1);
      await expect(page.getByTestId("people-caution")).toHaveCount(0);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
      await shot(page, `people-scam-done-${lang}-${width}`);
      await page.getByRole("button", { name: words.undo }).click();
      await expect(faces).toHaveCount(2);
      await expect(page.getByTestId("people-caution")).toBeVisible();
      expect(calls[1].path).toBe("/api/email/actions/b-1/undo");
    });
  }
}

test("a refusal keeps the mail and says so", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/ReaderActionRefused/);
  await open(page, "en", { refuse: true });
  await page.getByRole("button", { name: WORDS.en.report }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Nothing was moved." })).toBeVisible();
  await expect(page.getByTestId("people-face")).toHaveCount(2);
  await expect(page.getByText(WORDS.en.done)).toHaveCount(0);
});

test("only where the spam action is on, and only on a mail with a warning", async ({ page }) => {
  await open(page, "en");
  await page.getByTestId("people-face").nth(1).click();
  await expect(page.getByTestId("people-caution")).toHaveCount(0);
  await expect(page.getByRole("button", { name: WORDS.en.report })).toHaveCount(0);
  const off = await page.context().newPage();
  await open(off, "en", { spam: false });
  await expect(off.getByRole("button", { name: WORDS.en.report })).toHaveCount(0);
});
