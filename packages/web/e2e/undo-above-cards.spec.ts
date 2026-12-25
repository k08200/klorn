import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_ON,
  type Handler,
  listMail,
  mailbox,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The "Enable Klorn notifications" card and the two undo notices (a held send,
 * an archive / delete) share the bottom centre of a desktop window. The card
 * must never hide Undo: the offer runs out in seconds. A plain click proves
 * it, because Playwright refuses to click a button something else covers.
 */

const ROWS = [
  listMail("e-1", "Your receipt"),
  listMail("e-2", "Weekly picks", { date: new Date(Date.now() - 50 * 60_000).toISOString() }),
];

/** Signed in with the notification card on screen (a headless browser says "denied"). */
async function openWithCard(page: Page, extra?: Handler) {
  await page.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { get: () => "default" });
  });
  const box = mailbox(ROWS, (call) => {
    if (call.path === "/api/auth/me") {
      return { body: { user: { ...signedInUser(FLAGS_ON), mailV3: true } } };
    }
    return extra?.(call);
  });
  const api = await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  await page.goto("/email");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
  await expect(page.getByRole("dialog", { name: /notifications/i })).toBeVisible();
  return api;
}

test.describe("desktop 1440×900, the notification card open", () => {
  test.use({ viewport: DESKTOP });

  test("a held send can be taken back", async ({ page }) => {
    const api = await openWithCard(page, (call) => {
      if (call.path === "/api/email/compose") {
        const sendAt = new Date(Date.now() + 20_000).toISOString();
        return { status: 202, body: { held: true, outboxId: "h-1", sendAt, delaySeconds: 20 } };
      }
      if (call.path === "/api/email/outbox/h-1/cancel") return { body: { cancelled: true } };
      return undefined;
    });
    await page.getByRole("button", { name: "Compose" }).click();
    const compose = page.getByRole("dialog", { name: "New message" });
    await compose.getByRole("textbox", { name: "Recipient" }).fill("someone@example.com");
    await compose.getByRole("textbox", { name: "Subject" }).fill("Hello");
    await compose.getByRole("textbox", { name: "Message" }).fill("A test message.");
    await compose.getByRole("button", { name: /^Send/ }).click();

    const toast = page.getByTestId("undo-send-toast");
    await expect(toast).toBeVisible();
    await toast.getByRole("button", { name: "Undo" }).click({ timeout: 5_000 });
    await expect.poll(() => api.writes("/api/email/outbox/h-1/cancel").length).toBe(1);
  });

  for (const [answer, said, never] of [
    [{ status: "SENT", errorCode: null }, "Sent.", "wasn't sent"],
    [{ status: "FAILED", errorCode: "REFUSED" }, "wasn't sent", "Sent."],
    [{ status: "FAILED", errorCode: "OUTCOME_UNKNOWN" }, "may already have been sent", "Sent."],
  ] as const) {
    test(`a hold that ends as ${answer.errorCode ?? answer.status} says so`, async ({ page }) => {
      await openWithCard(page, (call) => {
        if (call.path === "/api/email/compose") {
          const sendAt = new Date(Date.now() + 1_000).toISOString();
          return { status: 202, body: { held: true, outboxId: "h-1", sendAt, delaySeconds: 1 } };
        }
        if (call.path === "/api/email/outbox/h-1") {
          return { body: { outboxId: "h-1", sendAt: null, result: null, ...answer } };
        }
        return undefined;
      });
      await page.getByRole("button", { name: "Compose" }).click();
      const compose = page.getByRole("dialog", { name: "New message" });
      await compose.getByRole("textbox", { name: "Recipient" }).fill("someone@example.com");
      await compose.getByRole("textbox", { name: "Subject" }).fill("Hello");
      await compose.getByRole("textbox", { name: "Message" }).fill("A test message.");
      await compose.getByRole("button", { name: /^Send/ }).click();
      await expect(page.getByText(said, { exact: said === "Sent." })).toBeVisible();
      await expect(page.getByText(never, { exact: never === "Sent." })).toHaveCount(0);
    });
  }

  test("a deleted mail can be brought back", async ({ page }) => {
    const api = await openWithCard(page);
    const target = page.getByTestId("mail-row").filter({ hasText: "Your receipt" });
    await target.hover();
    await target.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Moved to Trash" })).toBeVisible();

    await page.getByRole("button", { name: "Undo" }).click({ timeout: 5_000 });
    await expect.poll(() => api.writes("/api/email/actions/b-1/undo").length).toBe(1);
  });
});
