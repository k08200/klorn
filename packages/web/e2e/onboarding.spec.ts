import { expect, type Page, test } from "@playwright/test";

/**
 * First run with ONBOARDING_V2 off: a new account has no mail source, so
 * AuthGuard keeps it on /onboarding until one is attached. The API is mocked:
 * signing up here must never create a real account.
 */

interface SignUp {
  registrations: Record<string, unknown>[];
}

/** Sign up through the real form; ends on the first onboarding step. */
async function signUp(page: Page): Promise<SignUp> {
  const recorded: SignUp = { registrations: [] };
  const user = {
    id: "u1",
    email: "new-user@example.com",
    name: null,
    plan: "FREE",
    role: "USER",
    googleConnected: false,
    hasAnyMailSource: false,
  };
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/signup-status", (route) => route.fulfill({ json: { open: true } }));
  await page.route("**/api/auth/providers", (route) =>
    route.fulfill({ json: { providers: [{ id: "google" }] } }),
  );
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user } }));
  await page.route("**/api/auth/register", (route) => {
    recorded.registrations.push(route.request().postDataJSON());
    return route.fulfill({ json: { token: "e2e-test-token", user } });
  });

  await page.goto("/login");
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.locator('input[type="email"]').fill(user.email);
  await page.locator('input[type="password"]').fill("password123!");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("decisions worth acting on.");
  return recorded;
}

test.describe("Onboarding", () => {
  test("a signed-out visitor is sent to sign-in", async ({ page }) => {
    await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/login\?next=%2Fonboarding/);
  });

  test("a new account starts at the connect step, with an IMAP way in", async ({ page }) => {
    const { registrations } = await signUp(page);
    expect(registrations).toEqual([
      expect.objectContaining({ email: "new-user@example.com", password: "password123!" }),
    ]);
    await expect(page.getByRole("button", { name: /Connect Gmail & Calendar/ })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Connect it via IMAP in Settings" }),
    ).toHaveAttribute("href", "/settings/accounts");
  });

  test("the connect step cannot be skipped; only Settings opens without mail", async ({ page }) => {
    // "Skip for now" was removed when onboarding became a gate (#380).
    await signUp(page);
    await expect(page.getByRole("button", { name: /skip/i })).toHaveCount(0);
    await page.goto("/inbox");
    await expect(page).toHaveURL(/\/onboarding$/);
    await page.getByRole("link", { name: "Connect it via IMAP in Settings" }).click();
    await expect(page).toHaveURL(/\/settings\/accounts$/);
  });

  test("the progress dots show four steps, the first one active", async ({ page }) => {
    // The review step made it four (#791).
    await signUp(page);
    const dots = page.locator(".mt-12 > div");
    await expect(dots).toHaveCount(4);
    const widths = await dots.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().width),
    );
    for (const width of widths.slice(1)) expect(widths[0]).toBeGreaterThan(width);
  });

  test("the connect step says what Klorn does", async ({ page }) => {
    await signUp(page);
    for (const label of ["Read mail", "Track meetings", "Surface decisions"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
  });

  test("Connect remembers onboarding, then opens Google's consent page", async ({ page }) => {
    await signUp(page);
    const consent = "https://accounts.google.com/o/oauth2/v2/auth?client_id=e2e";
    // Read before the answer sends the page away: the flag must be set by then.
    let flag: string | null = null;
    await page.route("**/api/auth/google/start", async (route) => {
      flag = await page.evaluate(() => localStorage.getItem("klorn_onboarding_active"));
      await route.fulfill({ json: { url: consent } });
    });
    await page.route("https://accounts.google.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<h1>Google</h1>" }),
    );
    await page.getByRole("button", { name: /Connect Gmail & Calendar/ }).click();
    await expect(page).toHaveURL(consent);
    expect(flag).toBe("true");
  });
});
