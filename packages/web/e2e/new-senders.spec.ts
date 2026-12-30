import { expect, test } from "@playwright/test";
import en from "../src/lib/locales/en";

/**
 * New senders on Assistant › Approvals (#2230): a row says who wrote and what
 * about, and opens that mail. The API is mocked; the list itself is off by
 * default on the server (SCREENER_ENABLED).
 */

const LEO = "leo@northpier.example";
const BARE = "billing@fakturo.example";
const received = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

test("a new sender's row shows name, address and subject, and opens the mail", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("klorn-token", "e2e-test-token"));
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "u1",
          email: "operator@example.com",
          name: "Operator",
          plan: "PRO",
          role: "USER",
          timezone: "Asia/Seoul",
          googleConnected: true,
          googleNeedsReconnect: false,
          hasAnyMailSource: true,
        },
      },
    }),
  );
  await page.route("**/api/chat/pending-actions**", (route) =>
    route.fulfill({ json: { actions: [] } }),
  );
  await page.route("**/api/screener/pending", (route) =>
    route.fulfill({
      json: {
        pending: [
          {
            sender: LEO,
            messageCount: 2,
            lastReceivedAt: received,
            latest: { emailId: "m-2", name: "Leo Park", subject: "Berth prices for spring" },
          },
          // What an API older than the field sends.
          { sender: BARE, messageCount: 1, lastReceivedAt: received },
        ],
      },
    }),
  );
  await page.goto("/assistant/approvals");

  const list = page.getByRole("region", { name: en["screener.title"] });
  const leo = list.getByRole("link", { name: /Leo Park/ });
  await expect(leo).toContainText(LEO);
  await expect(leo).toContainText("Berth prices for spring");
  expect((await leo.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await expect(list.getByText(BARE)).toBeVisible();
  await expect(list.getByRole("link")).toHaveCount(1);
  if (process.env.SHOT) await list.screenshot({ path: process.env.SHOT });

  await leo.click();
  await expect(page).toHaveURL(/\/email\/m-2/);
});
