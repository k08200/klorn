import { readableClipboard } from "./support/clipboard";
import {
  DESKTOP,
  expect,
  expectTargets,
  FLAGS_ON,
  type Handler,
  horizontalOverflow,
  type Lang,
  lowestContrast,
  mailbox,
  PHONE,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * /code?mail=<id>: where "Copy code" on a notification lands. Every API call is
 * mocked; the code is asked for with a POST and never appears in the address.
 */

const PATH = "/api/notifications/desktop-verification-codes/mail-1";
const CODE = "004219";

function code(reply: () => { status?: number; body: unknown }): Handler {
  const box = mailbox([]);
  return (call) => (call.path === PATH && call.method === "POST" ? reply() : box.handler(call));
}
const live = (ms = 9 * 60_000) =>
  code(() => ({ body: { code: CODE, expiresAt: new Date(Date.now() + ms).toISOString() } }));

const TEXT: Record<Lang, { title: string; copy: string; copied: string }> = {
  en: { title: "Sign-in code", copy: "Copy code", copied: "Copied" },
  ko: { title: "인증번호", copy: "번호 복사", copied: "복사했습니다" },
  zh: { title: "验证码", copy: "复制验证码", copied: "已复制" },
};

for (const lang of ["en", "ko", "zh"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`shows and copies the code (${lang}, ${theme})`, async ({ page, context }) => {
      await readableClipboard(page, context);
      await page.setViewportSize(theme === "light" ? DESKTOP : PHONE);
      await signIn(page, { flags: FLAGS_ON, handler: live(), lang, theme });
      await page.goto("/code?mail=mail-1");
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { name: TEXT[lang].title })).toBeVisible();
      await expect(page.getByTestId("code")).toHaveText(CODE);
      await main.getByRole("button", { name: TEXT[lang].copy }).click();
      await expect(main.getByRole("button", { name: TEXT[lang].copied })).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE);
      expect(page.url()).not.toContain(CODE);
      const card = page.getByRole("region", { name: TEXT[lang].title });
      await expectTargets(card);
      expect((await lowestContrast(card)).ratio).toBeGreaterThanOrEqual(4.5);
      expect(await horizontalOverflow(page)).toBe(0);
      if (process.env.CODE_COPY_SHOTS) {
        await page.screenshot({ path: `${process.env.CODE_COPY_SHOTS}/code-${lang}-${theme}.png` });
      }
    });
  }
}

test("a refused clipboard says so and leaves the number selectable", async ({ page }) => {
  await signIn(page, { flags: FLAGS_ON, handler: live() });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
    });
  });
  await page.goto("/code?mail=mail-1");
  await page.getByRole("button", { name: "Copy code" }).click();
  await expect(page.getByText("Copy didn't work. Select the number and copy it.")).toBeVisible();
});

test("the code leaves the screen when it expires", async ({ page }) => {
  await signIn(page, { flags: FLAGS_ON, handler: live(4_000) });
  await page.goto("/code?mail=mail-1");
  await expect(page.getByTestId("code")).toHaveText(CODE);
  await expect(page.getByText("This code is no longer available")).toBeVisible();
  await expect(page.getByTestId("code")).toHaveCount(0);
});

test("without a mail in the address: no request, and it says the code is gone", async ({
  page,
}) => {
  const api = await signIn(page, { flags: FLAGS_ON, handler: live() });
  await page.goto("/code");
  await expect(page.getByText("This code is no longer available")).toBeVisible();
  expect(api.calls.filter((call) => call.path === PATH)).toEqual([]);
});

test("an expired code and a failed request read differently; the second can be retried", async ({
  page,
  consoleGuard,
}) => {
  consoleGuard.allow(/status of (404|503)|API 503/);
  let status = 503;
  await signIn(page, {
    flags: FLAGS_ON,
    handler: code(() => ({ status, body: { error: "no" } })),
  });
  await page.goto("/code?mail=mail-1");
  await expect(page.getByText("Couldn't get the code")).toBeVisible();
  status = 404;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("This code is no longer available")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the mail" })).toHaveAttribute(
    "href",
    "/email/mail-1",
  );
});
