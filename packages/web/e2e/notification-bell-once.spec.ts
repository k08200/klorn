import { expect, type Page, test } from "@playwright/test";

// The rail and the sidebar are both in the page and CSS shows one of them. Each
// used to run its own bell, so opening a page loaded the notifications four
// times over two sockets, and every "mail changed" event reloaded each list
// once per bell.

const SIZES = [
  { name: "phone", width: 390, height: 844 },
  { name: "rail", width: 700, height: 900 },
  { name: "phone on its side", width: 844, height: 390 },
  { name: "sidebar", width: 1440, height: 900 },
];

async function open(page: Page, shellV3: boolean) {
  const seen = { lists: 0, sockets: 0 };
  let push: (message: string) => void = () => {};
  await page.addInitScript(() => {
    localStorage.setItem("klorn-token", "test-token");
    const counter = window as unknown as { mailChanged: number };
    counter.mailChanged = 0;
    window.addEventListener("conversations-updated", () => {
      counter.mailChanged += 1;
    });
  });
  await page.routeWebSocket(/\/ws(\?|$)/, async (ws) => {
    seen.sockets += 1;
    push = (message) => ws.send(message);
    // A busy server opens the socket well after the page asked for the list.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) =>
      route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/me") {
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
          shellV3,
        },
      });
    }
    if (path === "/api/notifications") {
      seen.lists += 1;
      return json({ notifications: [], count: 0, unread: 0 });
    }
    return json({});
  });
  await page.goto("/settings");
  return { seen, push: (message: string) => push(message) };
}

for (const shellV3 of [true, false]) {
  for (const size of SIZES) {
    test(`one bell runs: ${size.name}, ${shellV3 ? "new" : "old"} shell`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      const { seen, push } = await open(page, shellV3);
      await expect.poll(() => seen.lists).toBe(1);
      // Past the socket's opening and the bell's own 1s guard.
      await page.waitForTimeout(3_000);
      expect(seen).toEqual({ lists: 1, sockets: 1 });

      push(
        JSON.stringify({
          type: "notification",
          payload: { type: "system", title: "conversations-updated", message: "" },
        }),
      );
      const mailChanged = () =>
        page.evaluate(() => (window as unknown as { mailChanged: number }).mailChanged);
      await expect.poll(mailChanged).toBe(1);
      await page.waitForTimeout(300);
      expect(await mailChanged()).toBe(1);
    });
  }
}
