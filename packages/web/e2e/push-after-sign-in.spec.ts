import { expect, type Page, test } from "@playwright/test";

/**
 * Alerts follow the session: signing out (here, or everywhere by a password
 * change) removes this browser from the server, so the next sign-in must add it
 * again. A password sign-in does not reload the page.
 */

const ENDPOINT = "https://push.example/this-browser";
const USER = { id: "u-1", email: "user@example.com", name: null, plan: "PRO", role: "USER" };

/** A browser that already allowed alerts and still holds its subscription. */
async function browserWithSubscription(page: Page) {
  await page.addInitScript((endpoint) => {
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    const subscription = {
      endpoint,
      toJSON: () => ({ endpoint, keys: { p256dh: "k", auth: "a" } }),
    };
    const registration = {
      active: null,
      waiting: null,
      installing: null,
      addEventListener: () => {},
      update: async () => {},
      pushManager: { getSubscription: async () => subscription },
    };
    ServiceWorkerContainer.prototype.getRegistration = async () => registration as never;
    ServiceWorkerContainer.prototype.register = async () => registration as never;
  }, ENDPOINT);
}

test("a password sign-in registers this browser again", async ({ page }) => {
  await browserWithSubscription(page);
  const calls: Array<{ path: string; body: Record<string, unknown>; auth?: string }> = [];
  await page.route(/\/api\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    calls.push({
      path,
      body: request.method() === "POST" ? (request.postDataJSON() ?? {}) : {},
      auth: request.headers().authorization,
    });
    const json =
      path === "/api/auth/login"
        ? { token: "new-token", user: USER }
        : path === "/api/auth/me"
          ? { user: { ...USER, googleConnected: true, hasAnyMailSource: true } }
          : path === "/api/notifications/vapid-key"
            ? { publicKey: "BAAA" }
            : {};
    await route.fulfill({ json });
  });
  const of = (path: string) => calls.filter((call) => call.path === path);

  await page.goto("/login");
  await page.locator('input[type="email"]').fill(USER.email);
  await page.locator('input[type="password"]').fill("a-password-1");
  expect(of("/api/notifications/push/subscribe")).toHaveLength(0);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect.poll(() => of("/api/notifications/push/subscribe").length).toBe(1);
  const [subscribe] = of("/api/notifications/push/subscribe");
  expect(subscribe?.body).toMatchObject({ endpoint: ENDPOINT });
  expect(subscribe?.auth).toBe("Bearer new-token");
});
