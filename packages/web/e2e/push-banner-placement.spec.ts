import { expect, type Page, test } from "@playwright/test";

/**
 * Where the "Enable Klorn notifications" card sits. Below 600px it is an inline
 * card on the home screen and Settings; it used to float over the tab bar and
 * over Reply / Later / Done in the reader, which could not be tapped until it
 * was dismissed. The headless shell CI runs reports notification permission as
 * "denied", so the card never rendered in any spec: this one sets "default",
 * what a real browser reports before it has been asked.
 */

const EMAIL_ID = "mail-1";
const TITLE = "Enable Klorn notifications";

const USER = {
  id: "user-1",
  email: "first-user@example.com",
  name: "First User",
  plan: "FREE",
  role: "USER",
  googleConnected: false,
  hasAnyMailSource: true,
  unifiedHome: true,
  mailV2: true,
};

const EMAIL = {
  id: EMAIL_ID,
  gmailId: "g-1",
  threadId: null,
  linkedInboxAccountId: null,
  from: "Dana Park <dana@example.com>",
  to: "first-user@example.com",
  cc: null,
  subject: "Contract renewal",
  snippet: "Could you confirm the terms?",
  body: "Could you confirm the terms?",
  date: new Date().toISOString(),
  labels: [],
  isRead: true,
  isStarred: false,
  priority: "NORMAL",
  tier: "QUEUE",
  tierReason: null,
  senderEmail: "dana@example.com",
  trust: null,
  category: null,
  summary: null,
  keyPoints: [],
  actionItems: [],
  sentiment: null,
  needsReply: false,
  renderHtml: null,
  unsubscribe: null,
  attachments: [],
};

async function open(page: Page, path: string, user: Record<string, unknown> = USER) {
  await page.addInitScript(() => {
    localStorage.setItem("klorn-token", "test-token");
    Object.defineProperty(Notification, "permission", { get: () => "default" });
  });
  const bodies: Record<string, unknown> = {
    "/api/auth/me": { user },
    [`/api/email/${EMAIL_ID}`]: EMAIL,
    [`/api/email/${EMAIL_ID}/next`]: { next: null },
    "/api/email/inboxes": { inboxes: [] },
    "/api/email": { emails: [], threads: [], source: "demo", total: 0, unread: 0 },
    "/api/notifications": { notifications: [] },
    "/api/notifications/alert-endpoints": { endpoints: [] },
    "/api/calendar": { events: [] },
    "/api/chat/conversations": { conversations: [] },
    "/api/chat/pending-actions": { actions: [] },
    "/api/commitments": { commitments: [] },
  };
  await page.route("**/api/**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(bodies[new URL(route.request().url()).pathname] ?? {}),
    }),
  );
  await page.goto(path);
  await expect(page.locator("#main")).toBeVisible();
}

for (const [shell, user] of [
  ["current shell", USER],
  ["v3 shell", { ...USER, shellV3: true }],
] as const) {
  test.describe(`phone 393×852, ${shell}`, () => {
    test.use({ viewport: { width: 393, height: 852 }, hasTouch: true });

    test("home: an inline card with 44px buttons that leaves the tab bar free", async ({
      page,
    }) => {
      await open(page, "/today", user);
      const card = page.getByRole("region", { name: TITLE });
      await expect(card).toBeVisible();
      await expect(page.locator("#main").getByText(TITLE)).toHaveCount(1);
      await expect(page.getByText(TITLE)).toHaveCount(1);
      for (const name of ["Later", "Enable"]) {
        const box = await card.getByRole("button", { name, exact: true }).boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      // A real click fails if anything covers the tab.
      await page.getByRole("link", { name: "Mail", exact: true }).last().click();
      await expect(page).toHaveURL(/\/email/);
      await expect(page.getByText(TITLE)).toHaveCount(0);
    });

    test("Later hides it, also after a reload", async ({ page }) => {
      await open(page, "/today", user);
      const card = page.getByRole("region", { name: TITLE });
      await card.getByRole("button", { name: "Later", exact: true }).click();
      await expect(card).toHaveCount(0);
      await page.reload();
      await expect(
        page.getByTestId("bottom-tabs").or(page.getByRole("navigation")).first(),
      ).toBeVisible();
      await expect(card).toHaveCount(0);
    });
  });
}

test.describe("phone reader", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true });

  test("nothing covers Reply", async ({ page }) => {
    await open(page, `/email/${EMAIL_ID}`);
    await expect(page.getByRole("heading", { level: 1, name: EMAIL.subject })).toBeVisible();
    await page
      .getByRole("toolbar")
      .getByRole("button", { name: "Reply", exact: true })
      .click({ timeout: 5_000 });
    await expect(page.getByRole("dialog", { name: "Reply" })).toBeVisible();
    await expect(page.getByText(TITLE)).toHaveCount(0);
  });
});

test.describe("desktop 1180×900", () => {
  test.use({ viewport: { width: 1180, height: 900 } });

  test("keeps the one floating card", async ({ page }) => {
    await open(page, "/today");
    await expect(page.getByRole("dialog", { name: "Enable push notifications" })).toBeVisible();
    await expect(page.getByText(TITLE)).toHaveCount(1);
  });
});
