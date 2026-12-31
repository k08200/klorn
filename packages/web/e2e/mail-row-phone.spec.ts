import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  listMail,
  mailbox,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/** The phone's mail row: whoever wrote comes first, the chips stand below the name. */

const inbox = (id: string | null, email: string, provider: string) => ({
  id,
  email,
  kind: id ? "linked" : "primary",
  needsReconnect: false,
  canSend: true,
  provider,
  purpose: null,
  label: null,
});
const LONG_AGO = "2024-11-23T09:41:00.000Z";
const MAILS = [
  listMail("m-1", "납품 일정과 견적 확인 부탁드립니다", {
    from: "정다운물류센터 <dawoon@example.com>",
    linkedInboxAccountId: "naver-1",
    tier: "MEETING",
    attachmentCount: 2,
    date: LONG_AGO,
  }),
  listMail("m-2", "계약서 수정안", {
    from: "김하늘 <haneul@example.com>",
    attachmentCount: 1,
    snippet: "지난주에 말씀드린 계약서 수정안을 보내드립니다.",
    isRead: false,
  }),
  // Every chip at once before a long subject.
  listMail("m-3", "하반기 공급 계약 갱신 조건과 단가표 확인 요청", {
    from: "박서준 <seojun@example.com>",
    linkedInboxAccountId: "naver-1",
    tier: "MEETING",
    threadCount: 12,
    snippet: "금요일까지 답을 부탁드립니다.",
    v3: {
      policyVersion: "v3.1",
      rank: null,
      held: false,
      threadTurn: "mine_to_reply",
      reasons: [],
      due: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      dueBucket: "thisWeek",
      dueDays: 3,
    },
  }),
];

async function open(page: Page, dark: boolean) {
  await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
  await page.addInitScript(
    (theme) => localStorage.setItem("klorn-theme", theme),
    dark ? "dark" : "light",
  );
  const box = mailbox(MAILS, (call) => {
    if (call.path === "/api/auth/me") {
      const user = { ...signedInUser(FLAGS_ON), mailV3: true, peopleHome: true, dueHorizon: true };
      return { body: { user } };
    }
    if (call.path === "/api/email/inboxes") {
      const inboxes = [
        inbox(null, "first-user@example.com", "GOOGLE"),
        inbox("naver-1", "first-user@naver.example", "NAVER"),
      ];
      return { body: { inboxes } };
    }
    return undefined;
  });
  await signIn(page, { flags: FLAGS_ON, handler: box.handler, lang: "ko" });
  await page.goto("/email?queue=all");
  await expect(page.getByTestId("mail-row")).toHaveCount(3);
}

for (const width of [360, 390]) {
  test.describe(`${width} px`, () => {
    test.use({
      serviceWorkers: "block",
      viewport: { width, height: 844 },
      hasTouch: true,
      // Firefox cannot be told to be a phone.
      isMobile: async ({ browserName }, use) => {
        await use(browserName !== "firefox");
      },
    });

    for (const dark of [false, true]) {
      test(`the sender's name has its room, ${dark ? "dark" : "light"}`, async ({ page }) => {
        await open(page, dark);
        const rows = page.getByTestId("mail-row");
        const long = rows.nth(0);
        // Five letters of Korean at this size, beside a clip and a long date.
        const name = await long.getByTestId("row-sender").boundingBox();
        expect(name?.width ?? 0).toBeGreaterThanOrEqual(73);
        // A short name is whole.
        const cut = await rows
          .nth(1)
          .getByTestId("row-sender")
          .evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(cut).toBeLessThanOrEqual(0);
        // Eight letters of a long subject, whatever chips the mail carries.
        const full = rows.nth(2);
        await expect(full.getByTestId("due-chip")).toBeVisible();
        await expect(full).toContainText("12");
        const subject = await full.getByTestId("row-subject").boundingBox();
        expect(subject?.width ?? 0).toBeGreaterThanOrEqual(116);
        // Nothing went missing: lane, account, clip, date.
        await expect(long).toContainText("Meeting");
        await expect(long).toContainText("첨부");
        await expect(long.locator("time")).toBeVisible();
        const account = long.getByRole("img", { name: /naver/i }).or(long.getByText(/naver/i));
        await expect(account.first()).toBeAttached();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        ).toBeLessThanOrEqual(0);
        await shot(page, `row-${width}-${dark ? "dark" : "light"}`);
      });
    }
  });
}
