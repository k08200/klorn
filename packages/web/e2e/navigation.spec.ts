import { expect, type Page, test } from "@playwright/test";

async function mockSignedIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("klorn-token", "test-token");
  });

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    const json = (body: unknown) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(body),
      });

    if (path === "/api/auth/me") {
      return json({
        user: {
          id: "user-1",
          email: "first-user@example.com",
          name: "First User",
          plan: "FREE",
          role: "USER",
          googleConnected: false,
          // Without a mail source AuthGuard sends every app route to /onboarding (#1037).
          hasAnyMailSource: true,
        },
      });
    }

    if (path === "/api/chat/conversations") {
      return json(
        method === "POST"
          ? { id: "thread-new" }
          : {
              conversations: [
                {
                  id: "thread-1",
                  title: "Investor follow-up",
                  pinned: false,
                  source: "user",
                  updatedAt: new Date().toISOString(),
                  _count: { messages: 1 },
                  pendingActionCount: 0,
                },
              ],
            },
      );
    }

    if (path === "/api/chat/pending-actions") return json({ actions: [] });
    if (path === "/api/commitments") return json({ commitments: [] });
    if (path === "/api/inbox/summary") {
      return json({ top3: [], today: { events: [], overdueTasks: [], todayTasks: [] } });
    }
    if (path === "/api/inbox/operating-plan") {
      return json({
        headline: "",
        mode: "observe",
        primaryAction: "",
        metrics: [],
        nextMoves: [],
        watchlist: [],
        outcomes: [],
      });
    }
    if (path === "/api/playbooks/recommendations") {
      return json({ generatedAt: "", playbooks: [], recommendations: [] });
    }
    if (path === "/api/work-graph/summary") return json({ generatedAt: "", contexts: [] });
    if (path === "/api/email") {
      return json({ emails: [], threads: [], source: "demo", total: 0, unread: 0 });
    }
    if (path === "/api/calendar") return json({ events: [] });
    if (path === "/api/notifications") return json({ notifications: [] });
    if (path === "/api/auth/google/status") return json({ connected: false });
    if (path === "/api/briefing/status") {
      return json({
        generated: false,
        note: null,
        push: {
          state: "not_sent",
          reason: null,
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
      });
    }

    return json({});
  });
}

test.describe("Navigation", () => {
  test.afterEach(async ({ page }) => {
    await page.evaluate(() => localStorage.clear()).catch(() => undefined);
    await page.goto("about:blank");
  });

  // The landing and its nav left the app (#719); sign-in is the signed-out page
  // and its Legal nav is the only one there.
  test("the sign-in page's Legal nav leads to Privacy and Terms", async ({ page, request }) => {
    for (const [name, path] of [
      ["Privacy", "/privacy"],
      ["Terms", "/terms"],
    ]) {
      // `next dev` compiles a page on its first request; do that before the click.
      await request.get(path);
      await page.goto("/login");
      const legal = page.getByRole("navigation", { name: "Legal" });
      await legal.getByRole("link", { name, exact: true }).click();
      await expect(page).toHaveURL(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
  });

  test("the brand mark links home, which brings a signed-out visitor back", async ({ page }) => {
    await page.goto("/reset-password");
    const brand = page.getByRole("link", { name: "Klorn", exact: true });
    await expect(brand).toHaveAttribute("href", "/");
    await brand.click();
    await expect(page).toHaveURL("/login");
  });

  test("unauthenticated user cannot access dashboard", async ({ page }) => {
    await page.addInitScript(() => localStorage.clear());
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login\?next=%2Finbox/);
    await expect(page.locator('input[type="email"]')).toBeVisible();
  });

  test("authenticated brand link returns to Approvals", async ({ page }) => {
    await mockSignedIn(page);
    await page.goto("/chat");

    // The four primary destinations (#349); Files joins only under UNIFIED_HOME.
    const sidebar = page.getByRole("complementary");
    for (const name of ["Approvals", "Mail", "Calendar", "Briefing"]) {
      await expect(sidebar.getByRole("link", { name, exact: true })).toBeVisible();
    }
    await expect(sidebar.getByRole("link", { name: "Files", exact: true })).toHaveCount(0);

    await page.getByRole("link", { name: "Open Approvals" }).click();
    await expect(page).toHaveURL(/\/inbox/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      /^Good (morning|afternoon|evening), First$/,
    );
  });

  test("mobile app navigation keeps the queue first and labels the current section", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSignedIn(page);

    await page.goto("/email");
    await expect(page.getByTestId("mobile-section-label")).toHaveText("Mail");

    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await expect(nav.getByRole("link").first()).toHaveText("Approvals");

    await page.goto("/calendar");
    await expect(page.getByTestId("mobile-section-label")).toHaveText("Calendar");
  });
});
