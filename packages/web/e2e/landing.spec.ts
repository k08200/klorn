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
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to Klorn" })).toBeVisible();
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

  test("the desktop app stays: signed out, the root goes to sign-in", async ({ page, baseURL }) => {
    await mockAuthProbes(page);
    await page.addInitScript(() => {
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        value: { invoke: () => Promise.resolve(null) },
      });
    });
    await page.route("https://app.klorn.ai/**", async (route) => {
      const { pathname, search } = new URL(route.request().url());
      const response = await route.fetch({ url: new URL(pathname + search, baseURL).href });
      await route.fulfill({ response });
    });
    await page.route("https://klorn.ai/**", (route) => route.fulfill({ body: "left the app" }));
    await page.goto("https://app.klorn.ai/login");
    await page.getByRole("link", { name: "Klorn", exact: true }).click();
    await expect(page).toHaveURL("https://app.klorn.ai/login");
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to Klorn" })).toBeVisible();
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

  test("the same card carries sign-in, registration and legal links", async ({ page }) => {
    await mockAuthProbes(page);
    await page.goto("/login");
    const card = page.locator(".auth-card");
    await expect(card.getByRole("link", { name: "Terms of Service" })).toHaveAttribute(
      "href",
      "/terms",
    );
    await expect(card.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute(
      "href",
      "/privacy",
    );
    await card.getByRole("button", { name: "Create an account" }).click();
    await expect(
      card.getByRole("heading", { level: 1, name: "Create your Klorn account" }),
    ).toBeVisible();
    await expect(card.locator("#name")).toBeFocused();
    await expect(page.getByRole("figure")).toHaveCount(0);
  });

  test("the root is kept out of search and carries no landing or pricing", async ({ request }) => {
    const html = await (await request.get("/")).text();
    expect(html).toMatch(/<meta name="robots" content="noindex/);
    expect(html).not.toContain("$29");
    expect(html).not.toContain("Decide what matters");
  });
});
