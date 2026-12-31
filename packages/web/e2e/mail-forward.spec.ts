import type { Page } from "@playwright/test";
import {
  type ApiCall,
  type ConsoleGuard,
  DESKTOP,
  expect,
  FLAGS_ON,
  listMail,
  mailbox,
  type Reply,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Forward in the reader, every API call mocked: shown only for a mail the server
 * says can be forwarded, F opens it but never while typing or with the sheet open,
 * the address fields have visible names, and a send whose answer was lost says so
 * and is sent again under the same request id.
 */

const PATH = "/api/email/e-1/forward";
const PREVIEW = {
  subject: "Fwd: Contract",
  text: "Text",
  complete: true,
  textHash: "a".repeat(64),
};

const CONTEXT = {
  tier: "INFO",
  tierReason: null,
  linkedInboxAccountId: null,
  firstContact: false,
  repliedCount: null,
  senderLabel: null,
  newerId: null,
  olderId: null,
};

async function openReader(page: Page, canForward: boolean, answer?: (call: ApiCall) => Reply) {
  const mail = {
    ...listMail("e-1", "Contract"),
    threadId: null,
    cc: null,
    body: "Text",
    renderHtml: null,
  };
  const user = { ...signedInUser(FLAGS_ON), keyboardTriage: true, webForward: true };
  const box = mailbox([listMail("e-1", "Contract")], (call) => {
    if (call.path === "/api/auth/me") return { body: { user } };
    if (call.path === "/api/email/e-1" && call.method === "GET") {
      return { body: { ...mail, unsubscribe: null, attachments: [], canForward } };
    }
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    if (call.path === "/api/email/e-1/reader-context") return { body: CONTEXT };
    if (call.path === PATH && call.method === "GET") return { body: PREVIEW };
    if (call.path === PATH) return answer?.(call);
    return undefined;
  });
  const api = await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  await page.goto("/email/e-1?markRead=false");
  await expect(page.getByRole("heading", { level: 1, name: "Contract" })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Mail actions" })).toBeVisible();
  return api;
}

const sheet = (page: Page) => page.getByRole("dialog", { name: "Forward" });

function allowServerErrors(consoleGuard: ConsoleGuard) {
  consoleGuard.allow(/500|API 5/);
}

test.use({ viewport: DESKTOP });
test.describe.configure({ timeout: 90_000 });

test("a mail that cannot be forwarded has no button and no key", async ({ page }) => {
  await openReader(page, false);
  await expect(page.getByRole("button", { name: "Forward" })).toHaveCount(0);
  await page.keyboard.press("f");
  await page.waitForTimeout(300);
  await expect(sheet(page)).toHaveCount(0);
});

test("F opens the sheet, and is a letter while typing or with the sheet open", async ({ page }) => {
  const api = await openReader(page, true);
  await expect(page.getByRole("button", { name: "Forward" })).toBeVisible();
  await page.keyboard.press("f");
  await expect(sheet(page)).toBeVisible();
  for (const name of ["To", "Cc (optional)", "Your note (optional)"]) {
    await expect(sheet(page).getByText(name, { exact: true })).toBeVisible();
    await expect(sheet(page).getByLabel(name, { exact: true })).toBeVisible();
  }
  const to = sheet(page).getByLabel("To", { exact: true });
  await to.press("f");
  await expect(to).toHaveValue("f");
  // Focus on a button of the open sheet: the key is not typed, and opens nothing again.
  await sheet(page).getByRole("button", { name: "Cancel" }).focus();
  const loads = api.calls.filter((call) => call.path === PATH).length;
  await page.keyboard.press("f");
  await page.waitForTimeout(300);
  await expect(sheet(page)).toHaveCount(1);
  expect(api.calls.filter((call) => call.path === PATH)).toHaveLength(loads);
});

test("a lost answer says the mail may have gone, and Send again repeats the same request", async ({
  page,
  consoleGuard,
  browserName,
}) => {
  allowServerErrors(consoleGuard);
  // The same refusal in Firefox's console: it prints no text of an Error.
  if (browserName === "firefox") consoleGuard.allow(/^\[client error\] Error JSHandle@object$/);
  let tries = 0;
  const api = await openReader(page, true, () => {
    tries += 1;
    return tries === 1 ? { status: 500, body: { error: "x" } } : { body: { success: true } };
  });
  await page.keyboard.press("f");
  await sheet(page).getByLabel("To", { exact: true }).fill("min@office.example");
  const send = sheet(page).getByRole("button", { name: "Send" });
  await send.click();
  await expect(sheet(page).getByText(/may have been sent/)).toBeVisible();
  await shot(page, "desktop-en-light-forward-unclear");
  await send.click();
  await expect(sheet(page)).toHaveCount(0);
  const [first, second] = api.writes(PATH).map((call) => call.body as { requestId: string });
  expect(first?.requestId).toMatch(/^[0-9a-f]{32}$/);
  expect(second).toEqual(first);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Forward opens from the mail's actions, with Send in view and nothing past the edge", async ({
    page,
  }) => {
    const api = await openReader(page, true, () => ({ body: { success: true } }));
    const button = page.getByRole("button", { name: "Forward" });
    if (await button.isVisible()) await button.click();
    else {
      await page.getByRole("button", { name: "More", exact: true }).first().click();
      await page.getByRole("menuitem", { name: "Forward" }).click();
    }
    await sheet(page).getByLabel("To", { exact: true }).fill("min@office.example");
    await sheet(page).getByLabel("Your note (optional)").fill("For your information.");
    const send = sheet(page).getByRole("button", { name: "Send" });
    await expect(send).toBeInViewport({ ratio: 1 });
    await shot(page, "phone-en-light-forward");
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over).toBe(0);
    await send.click();
    await expect(sheet(page)).toHaveCount(0);
    expect(api.writes(PATH)).toHaveLength(1);
  });
});
