import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_OFF,
  type Handler,
  listMail,
  mailbox,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The older compose dialog (MAIL_V3 off) sends from the account the list is
 * scoped to, shows which one, and asks in the app language (#2136). Every API
 * call mocked.
 */

const inbox = (over: Record<string, unknown>) => ({
  id: null,
  email: "me@example.com",
  kind: "primary",
  needsReconnect: false,
  provider: "GOOGLE",
  purpose: null,
  label: null,
  ...over,
});
const WORK = inbox({ id: "linked-1", email: "me@work.example", kind: "linked" });

async function openDialog(
  page: Page,
  inboxes: unknown[],
  scope?: string,
  lang: "en" | "ko" = "en",
) {
  const sent: string[] = [];
  const box = mailbox([listMail("e-1", "Your receipt")]);
  const handler: Handler = (call) => {
    if (call.path === "/api/auth/me") return { body: { user: signedInUser(FLAGS_OFF) } };
    if (call.path === "/api/email/inboxes") return { body: { inboxes } };
    return box.handler(call);
  };
  await signIn(page, { flags: FLAGS_OFF, handler, lang });
  await page.route("**/api/email/compose", async (route) => {
    sent.push(route.request().postData() ?? "");
    await route.fulfill({ json: { success: true } });
  });
  await page.goto("/email");
  await expect(page.getByText("Your receipt")).toBeVisible();
  if (scope) {
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("menuitemradio", { name: scope }).click();
  }
  await page.getByRole("button", { name: /^(Compose|메일 쓰기)$/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#compose-to").fill("dana@example.com");
  await dialog.locator("#compose-subject").fill("Renewal");
  await dialog.locator("textarea").fill("Hello");
  return { dialog, sent };
}

const accountOf = (form: string) =>
  form.match(/name="linkedInboxAccountId"\r\n\r\n([^\r]*)/)?.[1] ?? null;

test.use({ viewport: DESKTOP });

test("sends from the account the list is scoped to, and says so", async ({ page }) => {
  const { dialog, sent } = await openDialog(page, [inbox({}), WORK], "me@work.example");
  await expect(dialog.getByTestId("from-picker")).toHaveValue("linked-1");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "Send this email?" });
  await expect(ask).toContainText("From: me@work.example");
  await ask.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => sent.map(accountOf)).toEqual(["linked-1"]);
});

test("with every account listed it starts from the primary, and the pick is sent", async ({
  page,
}) => {
  const { dialog, sent } = await openDialog(page, [inbox({}), WORK]);
  await expect(dialog.getByTestId("from-picker")).toHaveValue("primary");
  await dialog.getByTestId("from-picker").selectOption("linked-1");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Send this email?" })
    .getByRole("button", { name: "Send", exact: true })
    .click();
  await expect.poll(() => sent.map(accountOf)).toEqual(["linked-1"]);
});

test("one account: no From row; Korean: the question is Korean", async ({ page }) => {
  const { dialog } = await openDialog(page, [inbox({})], undefined, "ko");
  await expect(dialog.getByTestId("from-picker")).toHaveCount(0);
  await dialog.getByRole("button", { name: "보내기", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "이 메일을 보낼까요?" });
  await expect(ask).toContainText("받는 사람: dana@example.com");
  await expect(ask).toContainText("제목: Renewal");
  await expect(ask).not.toContainText("보내는 계정");
});
