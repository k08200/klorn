import { expect, type Page, test } from "@playwright/test";

// Opening the app: Today and the menu's badge show the same "needs you" list,
// the slowest read of the opening, and once asked for it separately. And when
// the server cannot count the lanes in time (503), the counts are asked for once
// more and old ones are never left on screen as if they were current.

const LIST = {
  items: [],
  needsYouCount: 4,
  incomplete: [],
  generatedAt: "2026-12-01T09:00:00.000Z",
};
const lane = (total: number) => ({ total, unread: total, threads: total });
const COUNTS = {
  counts: { PUSH: lane(0), MEETING: lane(0), QUEUE: lane(37), INFO: lane(5), SILENT: lane(9) },
  source: "gmail",
};
const BUSY = { error: "Try again shortly.", code: "query-timeout", retryable: true };

/** The other reads of the opening, with nothing to show. */
const EMPTY: Record<string, unknown> = {
  "/api/calendar": { events: [] },
  "/api/notifications": { notifications: [] },
  "/api/notifications/alert-endpoints": { endpoints: [] },
  "/api/email/accounts/health": { accounts: [] },
  "/api/briefing/status": {
    date: "2026-12-01",
    generated: false,
    note: null,
    notification: null,
    push: {
      state: "none",
      reason: null,
      deliveryId: null,
      acceptedAt: null,
      receivedAt: null,
      clickedAt: null,
    },
    automation: {
      configured: false,
      enabled: false,
      briefingTime: null,
      timezone: "Asia/Seoul",
      reason: "no_config",
    },
  },
};

async function open(page: Page, path: string) {
  const seen = { needsYou: 0, counts: 0 };
  /** How many of the next counts reads answer 503. */
  const server = { busyCounts: 0 };
  await page.addInitScript(() => localStorage.setItem("klorn-token", "test-token"));
  await page.routeWebSocket(/\/ws(\?|$)/, () => {});
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (url === "/api/auth/me") {
      return json({
        user: {
          id: "user-1",
          email: "first-user@example.com",
          name: "First User",
          plan: "PRO",
          role: "USER",
          googleConnected: true,
          hasAnyMailSource: true,
          unifiedHome: true,
          mailV2: true,
          mailV3: true,
          shellV3: true,
        },
      });
    }
    if (url === "/api/today/needs-you") {
      seen.needsYou += 1;
      return json(LIST);
    }
    if (url === "/api/email/lane-counts") {
      seen.counts += 1;
      if (server.busyCounts > 0) {
        server.busyCounts -= 1;
        return json(BUSY, 503);
      }
      return json(COUNTS);
    }
    if (url === "/api/email") {
      return json({ emails: [], threads: [], source: "gmail", total: 0, unread: 0, page: 1 });
    }
    if (url === "/api/email/inboxes") return json({ inboxes: [] });
    return json(EMPTY[url] ?? {});
  });
  await page.goto(path);
  return { seen, server };
}

const mailChanged = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("conversations-updated")));

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("Today and the badge share one read of the list", async ({ page }) => {
  const { seen } = await open(page, "/today");
  await expect(page.getByTestId("needs-you-badge").filter({ visible: true })).toContainText(
    "4 need you",
  );
  await page.waitForTimeout(1_500);
  expect(seen.needsYou).toBe(1);

  await expect(page.getByRole("region", { name: /needs you/i })).toBeVisible();

  // New mail: still one read for both.
  await mailChanged(page);
  await expect.poll(() => seen.needsYou).toBe(2);
  await page.waitForTimeout(1_000);
  expect(seen.needsYou).toBe(2);
});

test("the badge has its number on the other pages too", async ({ page }) => {
  const { seen } = await open(page, "/email");
  const badge = page.getByTestId("needs-you-badge").filter({ visible: true });
  await expect(badge).toContainText("4 need you");
  expect(seen.needsYou).toBe(1);
  await mailChanged(page);
  await expect.poll(() => seen.needsYou).toBe(2);
  await expect(badge).toContainText("4 need you");
});

test("counts the server could not read are asked for once more, and shown", async ({ page }) => {
  const { seen, server } = await open(page, "/email");
  const lanes = page.getByRole("radiogroup", { name: "Lane" });
  await expect(lanes).toContainText("37");

  server.busyCounts = 1;
  await mailChanged(page);
  // The old number leaves at the first failure, not after the second.
  await expect(lanes).not.toContainText("37", { timeout: 3_000 });
  await expect(lanes).toContainText("37", { timeout: 10_000 });
  expect(seen.counts).toBe(3);
});

test("counts that fail twice stay off the screen until a read works", async ({ page }) => {
  const { seen, server } = await open(page, "/email");
  const lanes = page.getByRole("radiogroup", { name: "Lane" });
  await expect(lanes).toContainText("37");

  server.busyCounts = 2;
  await mailChanged(page);
  await expect.poll(() => seen.counts, { timeout: 10_000 }).toBe(3);
  await page.waitForTimeout(1_000);
  await expect(lanes).not.toContainText(/\d/);
  expect(seen.counts).toBe(3);

  await mailChanged(page);
  await expect(lanes).toContainText("37");
});
