import {
  expect,
  FLAGS_ON,
  type Flags,
  horizontalOverflow,
  listMail,
  mailbox,
  PHONE,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The first steps of a new person on a phone: a language on the sign-up, what
 * Naver can and cannot do before it is connected, and the first answer in
 * reach. Every API call is mocked, with made-up mail.
 */

const PEOPLE = { ...FLAGS_ON, shellV3: true, mailV3: true, peopleHome: true } as unknown as Flags;
const FROM = "박서연 <seoyeon@hanbit.example>";
const SUBJECT = "계약서 수정본, 오늘 확인 가능할까요?";
const WORDS = {
  ko: {
    signUp: "Klorn 계정 만들기",
    write: "직접 쓰기",
    alerts: "Klorn 밖에서는",
    connect: "연결",
    readOnly: "답장은 보낼 수 없습니다",
    naverSubmit: "네이버 메일 연결",
    done: "완료",
  },
  en: {
    signUp: "Create your Klorn account",
    write: "Write my own",
    alerts: "Urgent mail can't reach you",
    connect: "Connect",
    readOnly: "not answer it from Klorn",
    naverSubmit: "Connect Naver Mail",
    done: "Done",
  },
} as const;

test.use({ viewport: PHONE });

test("the sign-up offers a language and keeps it", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/auth/signup-status", (route) => route.fulfill({ json: { open: true } }));
  await page.goto("/login?mode=register");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(WORDS.en.signUp);
  const picker = page.locator("header select");
  expect((await picker.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await picker.selectOption("ko");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(WORDS.ko.signUp);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(WORDS.ko.signUp);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
});

for (const lang of ["ko", "en"] as const) {
  const words = WORDS[lang];

  test(`the first answer is in reach, the notice after it (${lang})`, async ({ page }) => {
    const mail = listMail("e-1", SUBJECT, { from: FROM, tier: "PUSH", needsReply: true });
    const box = mailbox([mail], (call) => {
      if (call.path === "/api/notifications/alert-endpoints/health") {
        return {
          body: {
            webPush: { state: "none", currentDevice: null },
            desktop: [],
            telegram: { linked: false },
            mobile: { registered: false },
            working: false,
          },
        };
      }
      if (call.path === "/api/today/needs-you") {
        const item = {
          id: "pushMail:e-1",
          kind: "pushMail",
          sourceId: "e-1",
          title: SUBJECT,
          why: "",
          from: FROM,
          tier: "PUSH",
          inboxAccountId: null,
          inboxLabel: null,
          primaryAction: "reply",
          href: "/email/e-1",
          at: new Date().toISOString(),
          overdue: false,
        };
        const generatedAt = new Date().toISOString();
        return { body: { needsYouCount: 1, items: [item], incomplete: [], generatedAt } };
      }
      return undefined;
    });
    await signIn(page, { flags: PEOPLE, lang, handler: box.handler });
    await page.goto("/today");
    const notice = page.getByText(words.alerts);
    await expect(notice).toBeVisible();
    const write = page.getByRole("button", { name: words.write });
    const button = await write.boundingBox();
    const bar = await page.getByRole("navigation").last().boundingBox();
    expect((button?.y ?? 9999) + (button?.height ?? 0)).toBeLessThanOrEqual(bar?.y ?? 0);
    expect((await notice.boundingBox())?.y).toBeGreaterThan(button?.y ?? 9999);
  });

  test(`Naver says what it cannot do, its steps one by one (${lang})`, async ({ page }) => {
    const user = { ...signedInUser(PEOPLE), onboardingV2: true, googleConnected: false };
    await signIn(page, {
      flags: PEOPLE,
      lang,
      handler: (call) => {
        if (call.path === "/api/auth/me")
          return { body: { user: { ...user, hasAnyMailSource: false } } };
        if (call.path === "/api/providers/available") {
          const naver = { provider: "NAVER", calendar: false, readOnly: true, canSend: false };
          return { body: { providers: [{ ...naver, additionalAccounts: true }] } };
        }
        if (call.path === "/api/naver-imap/status") {
          return { body: { connected: false, canConnect: true, connectOpen: true, accounts: [] } };
        }
        return undefined;
      },
    });
    await page.goto("/onboarding");
    await expect(page.getByText(words.readOnly)).toBeVisible();
    await page.getByRole("button", { name: words.connect, exact: true }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("button", { name: words.naverSubmit })).toBeVisible();
    await expect(sheet.getByRole("listitem")).toHaveCount(3);
    await expect(sheet.getByRole("button", { name: words.done, exact: true })).toHaveCount(0);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });
}
