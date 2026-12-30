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

interface Server {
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

function handler(server: Server): Handler {
  const box = mailbox([]);
  return (call) => {
    if (call.path === "/api/auth/me") {
      return {
        body: { user: { ...signedInUser(FLAGS_ON), mailAutoTidy: true, mailNotes: server.open } },
      };
    }
    if (call.path === CODE_PATH) {
      return {
        body: { code: "004219", expiresAt: new Date(Date.now() + 9 * 60_000).toISOString() },
      };
    }
    if (call.path === NOTES) return { body: { emailId: "mail-1", offerCodeTidy: server.offer } };
    if (call.path === SETTINGS) {
      return server.settingsStatus === 200
        ? { body: { success: true, data: { promotions: false, codes: true } } }
        : { status: server.settingsStatus, body: { error: "no" } };
    }
    if (call.path === "/api/email/tidy") {
      const settings = { promotions: false, codes: false };
      const none = { questions: [], senders: [], moved: [], movedLastDay: 0 };
      return { body: { success: true, data: { settings, stoppedAt: null, ...none } } };
    }
    if (call.path === "/api/email/mail-1") return { body: MAIL };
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

test("a refused switch says so and can be tried again", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/status of 503|API 503/);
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
