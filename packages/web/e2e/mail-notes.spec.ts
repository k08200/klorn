import { readableClipboard } from "./support/clipboard";
import {
  expect,
  expectTargets,
  FLAGS_ON,
  type Handler,
  horizontalOverflow,
  type Lang,
  listMail,
  lowestContrast,
  mailbox,
  PHONE,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Klorn's own lines about an open mail (GET /api/email/:id/notes): the offer to
 * turn on the 10-minute delete, on /code and in the code's mail. Every API call is
 * mocked. MAIL_NOTES_SHOTS=<dir> writes the pictures.
 */

const DESKTOP = { width: 1280, height: 800 };
const SHOTS = process.env.MAIL_NOTES_SHOTS;
const CODE_PATH = "/api/notifications/desktop-verification-codes/mail-1";
const NOTES = "/api/email/mail-1/notes";
const SETTINGS = "/api/email/tidy/settings";

const BILL = {
  currency: "KRW",
  amount: 128100,
  more: 84000,
  lastMonth: true,
  earlier: [
    { amount: 44100, receivedAt: "2026-11-28T03:00:00Z" },
    { amount: 41200, receivedAt: "2026-10-29T03:00:00Z" },
    { amount: 43800, receivedAt: "2026-09-29T03:00:00Z" },
  ],
  reason: "전기 사용량이 전월보다 210kWh 늘었습니다.",
};

interface Server {
  bill?: unknown;
  coupon?: unknown;
  /** The people-first Home. */
  home?: boolean;
  offer: boolean;
  open: boolean;
  settingsStatus: number;
}

const MAIL = {
  ...listMail("mail-1", "Your sign-in code", {
    from: "Acme <no-reply@acme.example>",
    senderEmail: "no-reply@acme.example",
  }),
  body: "Your code is 004219. It works for 10 minutes.",
  threadId: null,
  cc: null,
  renderHtml: null,
  attachments: [],
};

const BILL_MAIL = {
  from: "한빛전력 <bill@power.example>",
  senderEmail: "bill@power.example",
  subject: "[한빛전력] 12월 전기요금 청구서",
  body: "고객번호 : 0412345678\n청구금액 : 128,100원\n납기일 : 2027년 1월 25일\n전기 사용량이 전월보다 210kWh 늘었습니다.",
};

function handler(server: Server): Handler {
  const box = mailbox([]);
  return (call) => {
    if (call.path === "/api/auth/me") {
      return {
        body: {
          user: {
            ...signedInUser(FLAGS_ON),
            mailAutoTidy: true,
            mailNotes: server.open,
            ...(server.home ? { shellV3: true, peopleHome: true, entitled: true } : {}),
          },
        },
      };
    }
    if (call.path === "/api/today/needs-you") {
      const items = [
        {
          id: "pushMail:mail-1",
          kind: "pushMail",
          sourceId: "mail-1",
          title: BILL_MAIL.subject,
          why: "",
          from: BILL_MAIL.from,
          tier: "PUSH",
          inboxAccountId: null,
          inboxLabel: null,
          primaryAction: "open",
          href: "/email/mail-1",
          at: new Date().toISOString(),
          overdue: false,
        },
      ];
      return { body: { items, needsYouCount: 1, incomplete: [], generatedAt: "" } };
    }
    if (call.path === "/api/email/mail-1/caution") {
      return { body: { emailId: "mail-1", caution: null } };
    }
    if (call.path === "/api/email/waiting-on") return { body: { minDays: 2, items: [] } };
    if (call.path === "/api/commitments/due-soon") return { body: { items: [] } };
    if (call.path === "/api/calendar") return { body: { events: [] } };
    if (call.path === CODE_PATH) {
      return {
        body: { code: "004219", expiresAt: new Date(Date.now() + 9 * 60_000).toISOString() },
      };
    }
    if (call.path === NOTES)
      return {
        body: {
          emailId: "mail-1",
          offerCodeTidy: server.offer,
          bill: server.bill ?? null,
          coupon: server.coupon ?? null,
        },
      };
    if (call.path === SETTINGS) {
      if (server.settingsStatus === 200) server.offer = false;
      return server.settingsStatus === 200
        ? { body: { success: true, data: { promotions: false, codes: true } } }
        : { status: server.settingsStatus, body: { error: "no" } };
    }
    if (call.path === "/api/email/tidy") {
      const settings = { promotions: false, codes: false };
      const none = { questions: [], senders: [], moved: [], movedLastDay: 0 };
      return { body: { success: true, data: { settings, stoppedAt: null, ...none } } };
    }
    if (call.path === "/api/email/mail-1") {
      return { body: server.bill ? { ...MAIL, ...BILL_MAIL } : MAIL };
    }
    return box.handler(call);
  };
}
const server = (over: Partial<Server> = {}): Server => ({
  offer: true,
  open: true,
  settingsStatus: 200,
  ...over,
});

const TEXT: Record<Lang, { on: string; done: string; settings: string }> = {
  en: { on: "Turn on", done: "On. Code mail", settings: "Auto-delete settings" },
  ko: { on: "켜기", done: "켰습니다.", settings: "자동 삭제 설정" },
  zh: { on: "开启", done: "已开启。", settings: "自动删除设置" },
};

for (const place of ["/code?mail=mail-1", "/email/mail-1"]) {
  for (const [lang, theme, size] of [
    ["en", "light", DESKTOP],
    ["en", "dark", PHONE],
    ["ko", "light", PHONE],
    ["ko", "dark", DESKTOP],
    ["zh", "light", PHONE],
  ] as const) {
    test(`turns the 10-minute delete on from ${place} (${lang}, ${theme})`, async ({ page }) => {
      await page.setViewportSize(size);
      const api = await signIn(page, { flags: FLAGS_ON, handler: handler(server()), lang, theme });
      await page.goto(place);
      const offer = page.getByTestId("code-tidy-offer");
      await expect(offer).toBeVisible();
      await expectTargets(offer);
      expect((await lowestContrast(offer)).ratio).toBeGreaterThanOrEqual(4.5);
      expect(await horizontalOverflow(page)).toBe(0);
      if (SHOTS) {
        const at = place.startsWith("/code") ? "code" : "mail";
        await page.screenshot({ path: `${SHOTS}/c-${at}-${lang}-${theme}-${size.width}.png` });
      }
      expect(api.writes(SETTINGS)).toEqual([]);
      await offer.getByRole("button", { name: TEXT[lang].on }).click();
      await expect(offer).toContainText(TEXT[lang].done);
      await expect(offer.getByRole("link", { name: TEXT[lang].settings })).toHaveAttribute(
        "href",
        "/settings/lanes#auto-delete",
      );
      // Only the code rule: promotions stay as they were.
      expect(api.writes(SETTINGS).map((call) => call.body)).toEqual([{ codes: true }]);
    });
  }
}

test("says nothing when it is on already, or not open to the user", async ({ page }) => {
  const now = server({ offer: false });
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(now) });
  await page.goto("/code?mail=mail-1");
  await expect(page.getByTestId("code")).toBeVisible();
  await expect.poll(() => api.calls.some((call) => call.path === NOTES)).toBe(true);
  await expect(page.getByTestId("code-tidy-offer")).toHaveCount(0);
  now.open = false;
  api.calls.length = 0;
  await page.reload();
  await expect(page.getByTestId("code")).toBeVisible();
  expect(api.calls.filter((call) => call.path === NOTES)).toEqual([]);
});

test("a refused switch says so and can be tried again", async ({
  page,
  consoleGuard,
  browserName,
}) => {
  consoleGuard.allow(/status of 503|API 503/);
  // Firefox hands the same refusal over without its words.
  if (browserName === "firefox") consoleGuard.allow(/^\[client error\] Error JSHandle@object$/);
  const now = server({ settingsStatus: 503 });
  await signIn(page, { flags: FLAGS_ON, handler: handler(now) });
  await page.goto("/code?mail=mail-1");
  const offer = page.getByTestId("code-tidy-offer");
  await offer.getByRole("button", { name: "Turn on" }).click();
  await expect(offer).toContainText("Couldn't turn it on.");
  now.settingsStatus = 200;
  await offer.getByRole("button", { name: "Turn on" }).click();
  await expect(offer).toContainText("On. Code mail");
});

const LINE: Record<Lang, string> = {
  en: "Worth a look: ₩84,000 more than last month.",
  ko: "확인해 보세요. 지난달보다 ₩84,000 더 나왔습니다.",
  zh: "请留意：比上个月多 ₩84,000。",
};

for (const [lang, theme, size] of [
  ["en", "light", DESKTOP],
  ["en", "dark", PHONE],
  ["ko", "light", PHONE],
  ["ko", "dark", DESKTOP],
  ["zh", "light", PHONE],
] as const) {
  test(`a higher bill says how much (${lang}, ${theme})`, async ({ page }) => {
    await page.setViewportSize(size);
    const now = server({ offer: false, bill: BILL });
    await signIn(page, { flags: FLAGS_ON, handler: handler(now), lang, theme });
    await page.goto("/email/mail-1");
    const line = page.getByTestId("higher-bill");
    await expect(line).toContainText(LINE[lang]);
    for (const amount of ["₩44,100", "₩41,200", "₩43,800"])
      await expect(line).toContainText(amount);
    await expect(line).toContainText(BILL.reason);
    // It asks for a look and offers nothing to press.
    await expect(line.getByRole("button")).toHaveCount(0);
    expect((await lowestContrast(line)).ratio).toBeGreaterThanOrEqual(4.5);
    expect(await horizontalOverflow(page)).toBe(0);
    if (SHOTS)
      await page.screenshot({ path: `${SHOTS}/b-mail-${lang}-${theme}-${size.width}.png` });
  });
}

test("a bill whose mail gives no reason shows none", async ({ page }) => {
  const now = server({
    offer: false,
    bill: { ...BILL, currency: "USD", more: 82.5, lastMonth: false, reason: null },
  });
  await signIn(page, { flags: FLAGS_ON, handler: handler(now) });
  await page.goto("/email/mail-1");
  const line = page.getByTestId("higher-bill");
  await expect(line).toContainText("$82.50 more than last time.");
  await expect(line).not.toContainText("The mail says");
});

for (const [theme, size] of [
  ["light", DESKTOP],
  ["dark", PHONE],
] as const) {
  test(`the line stands above the bill on Home too (${theme})`, async ({ page }) => {
    await page.setViewportSize(size);
    const now = server({ offer: false, bill: BILL, home: true });
    await signIn(page, { flags: FLAGS_ON, handler: handler(now), lang: "ko", theme });
    await page.goto("/today");
    const line = page.getByTestId("higher-bill");
    await expect(line).toContainText(LINE.ko);
    expect((await lowestContrast(line)).ratio).toBeGreaterThanOrEqual(4.5);
    expect(await horizontalOverflow(page)).toBe(0);
    if (SHOTS) {
      await line.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/b-home-ko-${theme}-${size.width}.png` });
    }
  });
}

test("once turned on, it is not offered again on the way back", async ({ page, consoleGuard }) => {
  // The browser may ask for /favicon.ico, which the site does not have, while the
  // page's icon tag is swapped by the navigation.
  consoleGuard.allow(/status of 404/);
  await signIn(page, { flags: FLAGS_ON, handler: handler(server()) });
  await page.goto("/code?mail=mail-1");
  await page.getByTestId("code-tidy-offer").getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("code-tidy-offer")).toContainText("On. Code mail");
  // Inside the app: the page is not loaded again.
  await page.getByRole("link", { name: "Open the mail" }).click();
  await expect(page.getByRole("heading", { name: "Your sign-in code" })).toBeVisible();
  await expect(page.getByText("Your code is 004219.")).toBeVisible();
  await expect(page.getByTestId("code-tidy-offer")).toHaveCount(0);
});

for (const [lang, theme, size, words] of [
  ["en", "light", DESKTOP, "You have a coupon from this shop: 10% off"],
  ["ko", "dark", PHONE, "이 상점에서 받은 쿠폰이 있습니다: 10% 할인"],
] as const) {
  test(`a coupon without a last day is said on the shop's mail (${lang})`, async ({
    page,
    context,
  }) => {
    await readableClipboard(page, context);
    await page.setViewportSize(size);
    const coupon = {
      id: "c1",
      emailId: "mail-0",
      mailHere: true,
      sender: "Acme",
      kind: "coupon",
      percent: 10,
      amount: null,
      currency: null,
      code: "SPRING",
      lastDay: null,
    };
    const now = server({ offer: false, coupon });
    await signIn(page, { flags: FLAGS_ON, handler: handler(now), lang, theme });
    await page.goto("/email/mail-1");
    const note = page.getByTestId("shop-coupon");
    await expect(note).toContainText(words);
    await expectTargets(note);
    expect((await lowestContrast(note)).ratio).toBeGreaterThanOrEqual(4.5);
    expect(await horizontalOverflow(page)).toBe(0);
    if (SHOTS)
      await page.screenshot({ path: `${SHOTS}/a-shop-${lang}-${theme}-${size.width}.png` });
    await note.getByRole("button").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("SPRING");
  });
}
