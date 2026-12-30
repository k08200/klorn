import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_ON,
  type Handler,
  type Lang,
  listMail,
  mailbox,
  PHONE,
  type Reply,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Undo pressed while the server restarts: every held mail waits its undo time
 * once more after the start, so the Undo is carried over instead of failing.
 * Nothing says "cancelled" or "sent" before the server does.
 */

const RESTARTING: Reply = {
  status: 503,
  body: { error: "Klorn is restarting. Nothing was sent or changed.", code: "RESTARTING" },
};
const AWAY: Reply = { status: 502, body: {} };
const state = (status: string, seconds = 20): Reply => ({
  body: {
    outboxId: "h-1",
    status,
    sendAt: status === "HELD" ? new Date(Date.now() + seconds * 1000).toISOString() : null,
    errorCode: null,
    result: null,
  },
});

interface Server {
  cancel: () => Reply;
  read: () => Reply;
}

async function sendOne(page: Page, server: Server, lang: Lang = "en") {
  const handler: Handler = (call) => {
    if (call.path === "/api/auth/me") {
      return { body: { user: { ...signedInUser(FLAGS_ON), mailV3: true } } };
    }
    if (call.path === "/api/email/compose") {
      const sendAt = new Date(Date.now() + 10_000).toISOString();
      return { status: 202, body: { held: true, outboxId: "h-1", sendAt, delaySeconds: 10 } };
    }
    if (call.path === "/api/email/outbox/h-1/cancel") return server.cancel();
    if (call.path === "/api/email/outbox/h-1") return server.read();
    return undefined;
  };
  const api = await signIn(page, {
    flags: FLAGS_ON,
    lang,
    handler: mailbox([listMail("e-1", "Your receipt")], handler).handler,
  });
  await page.goto("/email");
  const words = {
    en: ["Compose", "New message", "Undo"],
    ko: ["메일 쓰기", "새 메일", "실행 취소"],
    zh: ["写邮件", "新邮件", "撤销"],
  }[lang];
  await page.getByRole("button", { name: words[0] }).first().click();
  const compose = page.getByRole("dialog", { name: words[1] });
  const fields = compose.locator("input:not([type=file])");
  await fields.nth(0).fill("someone@example.com");
  await fields.nth(1).fill("Hello");
  await compose.locator("textarea").fill("A test message.");
  await compose.locator("button").last().click();
  const toast = page.getByTestId("undo-send-toast");
  await expect(toast).toBeVisible();
  await expect(compose).toBeHidden();
  return { api, compose, toast, undo: toast.getByRole("button", { name: words[2] }) };
}

test.beforeEach(({ consoleGuard }) => {
  consoleGuard.allow(/\[client error\]|status of 50[023]|status of 409/);
});

const WAITING = {
  en: "Klorn is updating. Checking whether the send can still be undone.",
  ko: "Klorn을 업데이트하는 중이에요. 보내기를 취소할 수 있는지 확인하고 있어요.",
  zh: "Klorn 正在更新。正在确认是否还能撤销发送。",
};

for (const [lang, viewport] of [
  ["ko", DESKTOP],
  ["en", PHONE],
  ["zh", PHONE],
  ["ko", PHONE],
] as const) {
  test(`Undo fails, then the mail is held anew: taken back by itself, ${lang} ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    let up = false;
    const { api, compose, toast, undo } = await sendOne(
      page,
      {
        cancel: () => (up ? { body: { cancelled: true } } : RESTARTING),
        read: () => (up ? state("HELD") : AWAY),
      },
      lang,
    );
    await undo.click();
    await expect(toast.getByText(WAITING[lang])).toBeVisible();
    await expect(toast.getByRole("button")).toBeVisible();
    await expect(toast.getByRole("button")).toBeDisabled();
    await expect(toast).toBeInViewport({ ratio: 1 });
    await shot(page, `undo-restart-${lang}-${viewport.width}`);
    // Past the first undo time: the notice stays and nothing is claimed.
    await page.waitForTimeout(lang === "ko" ? 11_000 : 4_000);
    await expect(toast.getByText(WAITING[lang])).toBeVisible();
    await expect(compose).toBeHidden();
    up = true;
    await expect(compose).toBeVisible({ timeout: 10_000 });
    await expect(compose.locator("textarea")).toHaveValue("A test message.");
    await expect(toast).toBeHidden();
    expect(api.writes("/api/email/outbox/h-1/cancel")).toHaveLength(2);
  });
}

test("Undo fails, then the mail was sent: said plainly, the text does not come back", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  let up = false;
  const { api, compose, toast, undo } = await sendOne(page, {
    cancel: () => AWAY,
    read: () => (up ? state("SENT") : AWAY),
  });
  await undo.click();
  await expect(toast.getByText(WAITING.en)).toBeVisible();
  up = true;
  await expect(page.getByText("Too late to undo — it has already been sent.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(toast).toBeHidden();
  await expect(compose).toBeHidden();
  expect(api.writes("/api/email/outbox/h-1/cancel")).toHaveLength(1);
});

test("Undo fails and no answer comes: look in Sent, never cancelled", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.clock.install();
  const { compose, toast, undo } = await sendOne(page, { cancel: () => AWAY, read: () => AWAY });
  await undo.click();
  await expect(toast.getByText(WAITING.en)).toBeVisible();
  for (let i = 0; i < 59; i += 1) await page.clock.runFor(3_000);
  await expect(toast.getByText(WAITING.en)).toBeVisible();
  for (let i = 0; i < 4; i += 1) await page.clock.runFor(3_000);
  await expect(page.getByText(/^This email may already have been sent/)).toBeVisible();
  await expect(toast).toBeHidden();
  await expect(compose).toBeHidden();
  await expect(page.getByText(/undone|canceled|cancelled/i)).toHaveCount(0);
});

test("the second Undo is refused: the button is back with the new time", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  let answer: Reply = RESTARTING;
  const { compose, toast, undo } = await sendOne(page, {
    cancel: () => answer,
    read: () => state("HELD", 25),
  });
  await undo.click();
  await expect(toast.getByText(WAITING.en)).toBeVisible();
  answer = { status: 500, body: { error: "x" } };
  await expect(page.getByText(/It hasn't left yet/)).toBeVisible({ timeout: 10_000 });
  await expect(toast.getByText(/2\ds/)).toBeVisible();
  answer = { body: { cancelled: true } };
  await undo.click();
  await expect(compose).toBeVisible();
  await expect(compose.locator("textarea")).toHaveValue("A test message.");
});
