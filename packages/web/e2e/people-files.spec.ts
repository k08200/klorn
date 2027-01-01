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
  type Theme,
  test,
} from "./support/mail-cleanup";

/**
 * A mail's files on the People home (founder design v10, pictures 1 and 2):
 * what the file says is behind its card, and Open shows it here. Every API call
 * is mocked, with a made-up mail and file.
 */

const PEOPLE = { ...FLAGS_ON, shellV3: true, mailV3: true, peopleHome: true } as unknown as Flags;
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const file = (id: string, filename: string, extra: Record<string, unknown> = {}) => ({
  id,
  filename,
  mimeType: "application/pdf",
  size: 240 * 1024,
  summary: null,
  textPreview: null,
  keyPoints: [],
  extractedFields: {},
  category: null,
  analysisStatus: "DONE",
  analysisError: null,
  ...extra,
});
const CONTRACT = file("f-1", "계약서_수정본.pdf", {
  textPreview:
    "물품 공급 계약서\n제3조 대금 지급\n물품을 받은 날부터 45일 안에 대금을 지급한다.\n제4조 납품",
});
/** The changed line as the server reads it from the file. */
interface Clause {
  attachmentId: string;
  heading: string | null;
  before: string;
  from: string | null;
  to: string;
  after: string;
}
const CLAUSE: Clause = {
  attachmentId: "f-1",
  heading: "제3조 대금 지급",
  before: "물품을 받은 날부터 ",
  from: "30일",
  to: "45일",
  after: " 안에 대금을 지급한다.",
};
const PICTURE = file("f-2", "도장.png", { mimeType: "image/png", size: 9000, canView: true });

const handler =
  (suspicious: boolean, asks: boolean, clause: Clause | null): Handler =>
  (call) => {
    const fixed: Record<string, unknown> = {
      "/api/auth/me": { user: { ...signedInUser(PEOPLE), entitled: !asks } },
      "/api/today/needs-you": {
        needsYouCount: 1,
        items: [
          {
            id: "pushMail:e-1",
            kind: "pushMail",
            sourceId: "e-1",
            title: "계약서 수정본, 오늘 확인 가능할까요?",
            why: "",
            from: "박서연 <seoyeon@hanbit.example>",
            tier: "PUSH",
            inboxAccountId: null,
            inboxLabel: null,
            primaryAction: "reply",
            href: "/email/e-1",
            at: new Date().toISOString(),
            overdue: false,
          },
        ],
        incomplete: [],
        generatedAt: "",
      },
      "/api/email/waiting-on": { minDays: 2, items: [] },
      "/api/calendar": { events: [] },
      "/api/notifications": { notifications: [], unread: 0 },
      "/api/email/e-1": {
        id: "e-1",
        gmailId: "g-1",
        threadId: null,
        linkedInboxAccountId: null,
        from: "박서연 <seoyeon@hanbit.example>",
        senderEmail: "seoyeon@hanbit.example",
        to: "nora@work.example",
        subject: "계약서 수정본",
        body: "안녕하세요, 지난번에 말씀드린 계약서 수정본을 보내드립니다.\n\n지급일을 30일에서 45일로 바꿨고 나머지는 그대로입니다.\n\n박서연 드림",
        snippet: null,
        date: new Date().toISOString(),
        attachments: [CONTRACT, PICTURE],
      },
      "/api/email/e-1/caution": {
        emailId: "e-1",
        caution: suspicious ? { reasons: [{ kind: "newSender" }], knownContact: null } : null,
      },
    };
    if (call.method === "GET" && call.path in fixed) return { body: fixed[call.path] };
    if (call.path === "/api/email/e-1/answer-choices") {
      return {
        body: {
          emailId: "e-1",
          to: "seoyeon@hanbit.example",
          subject: "Re: 계약서 수정본",
          question: "지급일을 45일로 바꿀까요?",
          change: { label: "대금 지급일", from: "30일", to: "45일" },
          highlights: ["30일에서 45일로 바꿨고"],
          choices: [
            { label: "네, 45일로 바꿀게요", reply: "서연님, 지급일은 45일로 진행하겠습니다." },
            {
              label: "30일로 할게요",
              reply: "서연님, 지급일은 기존대로 30일로 부탁드립니다.",
            },
          ],
          cached: false,
          ...(clause && { clause }),
        },
      };
    }
    return undefined;
  };

async function open(
  page: Page,
  options: {
    width?: number;
    height?: number;
    theme?: Theme;
    suspicious?: boolean;
    asks?: boolean;
    clause?: Clause;
  } = {},
) {
  const { width = 1600, height = 900, theme = "light", suspicious = false, asks = false } = options;
  const clause = options.clause ?? null;
  await page.setViewportSize({ width, height });
  await signIn(page, {
    flags: PEOPLE,
    lang: "ko",
    theme,
    handler: handler(suspicious, asks, clause),
  });
  await page.route("**/api/email/e-1/attachments/*/view", (route) =>
    route.fulfill({ contentType: "image/png", body: PIXEL }),
  );
  await page.goto("/today");
  await expect(page.getByText("계약서_수정본.pdf")).toBeVisible();
}
const said = (page: Page) => page.getByTestId("people-file-said");

test("the file says how it begins, then where the change stands", async ({ page }) => {
  // A plan without ready answers shows the first state, one with them the second.
  await open(page, { asks: true });
  // The picture has no words, so only the contract says something.
  await expect(said(page)).toHaveCount(1);
  await expect(said(page)).toContainText("물품 공급 계약서");
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await open(page, {});
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("지급일을 45일로 바꿀까요?");
  await expect(said(page)).toContainText("물품을 받은 날부터 45일 안에");
  await expect(said(page).locator("b")).toHaveText("45일");
  await expect(page.getByText("PDF, 240KB")).toBeVisible();
  await shot(page, "people-files-1600");
});

for (const [name, options] of [
  ["1280", { width: 1280, height: 800 }],
  ["390-dark", { width: 390, height: 844, theme: "dark" }],
] as const) {
  test(`the old value is struck through beside the new one, ${name}`, async ({ page }) => {
    await open(page, { ...options, clause: CLAUSE });
    const changed = page.getByTestId("people-file-changed");
    await expect(changed).toContainText("제3조 대금 지급");
    await expect(changed.locator("s")).toHaveText("30일");
    await expect(changed.locator("b")).toHaveText("45일");
    await expect(changed).toContainText("물품을 받은 날부터 30일 45일 안에");
    // Not the file's beginning as well.
    await expect(said(page)).toHaveCount(0);
    await changed.scrollIntoViewIfNeeded();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    await shot(page, `people-files-clause-${name}`);
  });
}

test("without an earlier file only the new value is marked", async ({ page }) => {
  await open(page, { clause: { ...CLAUSE, from: null } });
  const changed = page.getByTestId("people-file-changed");
  await expect(changed.locator("b")).toHaveText("45일");
  await expect(changed.locator("s")).toHaveCount(0);
});

test("a suspicious mail's file shows no clause", async ({ page }) => {
  await open(page, { suspicious: true, clause: CLAUSE });
  await expect(page.getByTestId("people-file-changed")).toHaveCount(0);
});

test("Open shows a picture here; a file that cannot be shown opens in Mail", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("link", { name: /계약서_수정본/ })).toHaveAttribute(
    "href",
    /^\/email\/e-1\?/,
  );
  await page.getByRole("button", { name: /도장\.png/ }).click();
  const dialog = page.getByRole("dialog", { name: "도장.png" });
  await expect(dialog.getByRole("img", { name: "도장.png" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/today/);
});

test("a suspicious mail's files are names only", async ({ page }) => {
  await open(page, { suspicious: true });
  await expect(page.getByText("확인", { exact: false }).first()).toBeVisible();
  await expect(said(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /도장\.png/ })).toHaveCount(0);
});

for (const [name, options] of [
  ["1000-dark", { width: 1000, height: 750, theme: "dark" }],
  ["390", { width: 390, height: 844 }],
] as const) {
  test(`fits ${name}`, async ({ page }) => {
    await open(page, options);
    await said(page).scrollIntoViewIfNeeded();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    await shot(page, `people-files-${name}`);
  });
}
