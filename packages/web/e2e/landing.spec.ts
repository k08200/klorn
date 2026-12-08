import { expect, type Page, test } from "@playwright/test";

/**
 * The app root. The marketing landing moved to https://klorn.ai (website/) in
 * #719; `/` here only routes visitors (components/root-redirect.tsx).
 */

async function mockAuthProbes(page: Page) {
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/signup-status", (route) => route.fulfill({ json: { open: true } }));
  await page.route("**/api/auth/providers", (route) =>
    route.fulfill({ json: { providers: [{ id: "google" }] } }),
  );
}

test.describe("App root", () => {
  test("a signed-out visitor lands on sign-in", async ({ page }) => {
    await mockAuthProbes(page);
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.locator("h1")).toContainText("All your mail and calendars,");
    await expect(page.locator("h1")).toContainText("in one calm place.");
  });

  test("on the hosted app origin, a signed-out visitor goes to klorn.ai", async ({
    page,
    baseURL,
  }) => {
    await mockAuthProbes(page);
    // The server under test, answering as app.klorn.ai; nothing leaves the machine.
    await page.route("https://app.klorn.ai/**", async (route) => {
      const { pathname, search } = new URL(route.request().url());
      const response = await route.fetch({ url: new URL(pathname + search, baseURL).href });
      await route.fulfill({ response });
    });
    await page.route("https://klorn.ai/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<h1>klorn.ai</h1>" }),
    );
    await page.goto("https://app.klorn.ai/");
    await expect(page).toHaveURL("https://klorn.ai/");
  });

  test("a signed-in visitor goes to their home, not to sign-in", async ({ page }) => {
    await mockAuthProbes(page);
    await page.addInitScript(() => localStorage.setItem("klorn-token", "e2e-test-token"));
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: {
          user: {
            id: "u1",
            email: "operator@example.com",
            name: "Operator",
            plan: "FREE",
            role: "USER",
            googleConnected: false,
            hasAnyMailSource: true,
          },
        },
      }),
    );
    await page.goto("/");
    await expect(page).toHaveURL(/\/inbox$/);
  });

  test("sign-in shows one example message per lane", async ({ page }) => {
    await mockAuthProbes(page);
    await page.goto("/login");
    const preview = page.getByRole("figure", {
      name: "Example of Klorn sorting mail into five lanes",
    });
    await expect(preview).toBeVisible();
    await expect(preview.getByRole("listitem")).toHaveCount(5);
    await expect(preview.getByText("Contract redline: sign-off by 3 pm")).toBeVisible();
  });

  test("the root is kept out of search and carries no landing or pricing", async ({ request }) => {
    const html = await (await request.get("/")).text();
    expect(html).toMatch(/<meta name="robots" content="noindex/);
    expect(html).not.toContain("$29");
    expect(html).not.toContain("Decide what matters");
  });
});
