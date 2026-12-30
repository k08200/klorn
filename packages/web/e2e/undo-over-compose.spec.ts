import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_ON,
  type Handler,
  listMail,
  mailbox,
  PHONE,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Undo send while the next mail is being written (#2123): the notice stays
 * clickable and never lies on the compose window's own buttons. A plain click
 * proves it, because Playwright refuses to click a button something covers.
 */

const HELD: Handler = (call) => {
  if (call.path === "/api/auth/me") {
    return { body: { user: { ...signedInUser(FLAGS_ON), mailV3: true } } };
  }
  if (call.path === "/api/email/compose") {
    const sendAt = new Date(Date.now() + 25_000).toISOString();
    return { status: 202, body: { held: true, outboxId: "h-1", sendAt, delaySeconds: 25 } };
  }
  if (call.path === "/api/email/outbox/h-1/cancel") return { body: { cancelled: true } };
  return undefined;
};

/** One mail held for undo, and an empty compose window open for the next. */
async function sendThenComposeAgain(page: Page) {
  const api = await signIn(page, {
    flags: FLAGS_ON,
    handler: mailbox([listMail("e-1", "Your receipt")], HELD).handler,
  });
  await page.goto("/email");
  await page.getByRole("button", { name: "Compose" }).click();
  const compose = page.getByRole("dialog", { name: "New message" });
  await compose.getByRole("textbox", { name: "Recipient" }).fill("someone@example.com");
  await compose.getByRole("textbox", { name: "Subject" }).fill("Hello");
  await compose.getByRole("textbox", { name: "Message" }).fill("A test message.");
  await compose.getByRole("button", { name: /^Send/ }).click();
  await expect(page.getByTestId("undo-send-toast")).toBeVisible();
  await page.getByRole("button", { name: "Compose" }).click();
  await expect(compose).toBeVisible();
  return { api, compose, toast: page.getByTestId("undo-send-toast") };
}

for (const [name, viewport] of [
  ["desktop", DESKTOP],
  ["small window", { width: 1024, height: 700 }],
  ["phone", PHONE],
] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("Undo is clickable over compose, and compose's buttons stay clear", async ({ page }) => {
      const { api, compose, toast } = await sendThenComposeAgain(page);
      await compose.getByRole("textbox", { name: "Recipient" }).fill("other@example.com");
      await compose.getByRole("textbox", { name: "Subject" }).fill("Next");
      await compose.getByRole("textbox", { name: "Message" }).fill("Next one.");
      for (const button of ["Close", /Attach/, "Cancel", /^Send/]) {
        await compose
          .getByRole("button", { name: button })
          .first()
          .click({ trial: true, timeout: 3_000 });
      }
      await toast.getByRole("button", { name: "Undo" }).click({ timeout: 3_000 });
      await expect.poll(() => api.writes("/api/email/outbox/h-1/cancel").length).toBe(1);
    });
  });
}
