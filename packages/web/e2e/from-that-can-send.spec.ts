import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_OFF,
  type Handler,
  listMail,
  mailbox,
  PHONE,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * A new mail starts from an account mail can leave from, in both compose
 * surfaces: a person who signed up without Google has a primary address, but no
 * mailbox behind it. Every API call mocked.
 */

const inbox = (over: Record<string, unknown>) => ({
  id: null,
  email: "dana@naver.example",
  kind: "primary",
  needsReconnect: false,
  canSend: true,
  provider: "GOOGLE",
  purpose: null,
  label: null,
  ...over,
});
const NO_GOOGLE = inbox({ canSend: false });
const NAVER = inbox({ id: "naver-1", email: "dana@naver.com", kind: "linked", provider: "NAVER" });
const OUTLOOK = inbox({
  id: "outlook-1",
  email: "dana@outlook.example",
  kind: "linked",
  provider: "OUTLOOK",
});
const REFUSED = {
  error: "Google is not connected. Nothing was sent.",
  code: "SENDER_NOT_CONNECTED",
};

const card = (page: Page) => page.getByRole("dialog", { name: /^(New message|새 메일)/ }).first();
const send = (page: Page) => card(page).getByRole("button", { name: /^(Send|보내기)$/ });
const accountOf = (form: string) =>
  form.match(/name="linkedInboxAccountId"\r\n\r\n([^\r]*)/)?.[1] ?? null;

async function write(
  page: Page,
  mailV3: boolean,
  inboxes: unknown[],
  { refuse = false, lang = "en" as "en" | "ko" } = {},
) {
  const sent: (string | null)[] = [];
  const box = mailbox([listMail("e-1", "Your receipt")]);
  const handler: Handler = (call) => {
    if (call.path === "/api/auth/me") {
      return { body: { user: { ...signedInUser(FLAGS_OFF), mailV3 } } };
    }
    if (call.path === "/api/email/inboxes") return { body: { inboxes } };
    return box.handler(call);
  };
  await signIn(page, { flags: FLAGS_OFF, handler, lang });
  await page.addInitScript(() => localStorage.setItem("klorn.mailV3.lastFrom", "primary"));
  await page.route("**/api/email/compose", async (route) => {
    sent.push(accountOf(route.request().postData() ?? ""));
    await route.fulfill(refuse ? { status: 501, json: REFUSED } : { json: { success: true } });
  });
  await page.goto("/email");
  await expect(page.getByText("Your receipt")).toBeVisible();
  await page.getByRole("button", { name: /^(Compose|메일 쓰기)$/ }).click();
  await card(page).locator("input[type=email]").fill("lee@example.com");
  await card(page)
    .getByPlaceholder(/^(Subject|제목)$/)
    .fill("Renewal");
  await card(page).locator("textarea").fill("Hello");
  return sent;
}

async function press(page: Page, mailV3: boolean) {
  await send(page).click();
  if (mailV3) return;
  const ask = page.getByRole("dialog", { name: /^(Send this email\?|이 메일을 보낼까요\?)$/ });
  await ask.getByRole("button", { name: /^(Send|보내기)$/ }).click();
}

for (const [name, mailV3] of [
  ["docked card (MAIL_V3)", true],
  ["dialog", false],
] as const) {
  test.describe(name, () => {
    test.use({ viewport: DESKTOP });

    test("without Google it leaves from the one connected account", async ({ page }) => {
      const sent = await write(page, mailV3, [NO_GOOGLE, NAVER]);
      if (mailV3) await expect(card(page)).toContainText("dana@naver.com");
      await expect(card(page)).not.toContainText("dana@naver.example");
      await press(page, mailV3);
      await expect.poll(() => sent).toEqual(["naver-1"]);
    });

    test("without Google and with two accounts only these are offered", async ({ page }) => {
      const sent = await write(page, mailV3, [NO_GOOGLE, NAVER, OUTLOOK]);
      const picker = card(page).getByTestId("from-picker");
      await expect(picker).toHaveValue("naver-1");
      expect(await picker.locator("option").count()).toBe(2);
      await picker.selectOption("outlook-1");
      await press(page, mailV3);
      await expect.poll(() => sent).toEqual(["outlook-1"]);
    });

    for (const [size, viewport] of [
      ["1440", DESKTOP],
      ["390", PHONE],
    ] as const) {
      test.describe(size, () => {
        test.use({ viewport });

        test("with no account at all it says so and cannot be sent", async ({ page }) => {
          await write(page, mailV3, [NO_GOOGLE], { lang: "ko" });
          await expect(card(page)).toContainText(
            "연결된 계정이 없어요. 설정에서 계정을 연결하면 메일을 보낼 수 있어요.",
          );
          await expect(card(page)).not.toContainText("다시 연결");
          await expect(send(page)).toBeDisabled();
          await shot(page, `from-none-${mailV3 ? "card" : "dialog"}-${size}`);
        });
      });
    }

    test("a refusal is said at once in words, and the mail stays", async ({
      page,
      consoleGuard,
      browserName,
    }) => {
      consoleGuard.allow(/501/);
      // The same refusal in Firefox's console: it prints no text of an Error.
      if (browserName === "firefox") consoleGuard.allow(/^\[client error\] Error JSHandle@object$/);
      // The connection was removed after the list was read.
      const sent = await write(page, mailV3, [inbox({})], { refuse: true, lang: "ko" });
      await press(page, mailV3);
      await expect(card(page).getByRole("alert")).toContainText("구글이 연결되어 있지 않아");
      await expect(card(page).locator("textarea")).toHaveValue("Hello");
      expect(sent).toEqual(["primary"]);
    });
  });
}
