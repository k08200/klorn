import { expect, type Page, test } from "@playwright/test";

// The rail and the sidebar are both in the page and CSS shows one of them. Each
// used to run its own bell, so opening a page loaded the notifications four
// times over two sockets, and every "mail changed" event reloaded each list
// once per bell. Below 600px the phone header's bell is the only one, and it
// must keep running while the full-screen reader hides that header.

const SIZES = [
  { name: "phone", width: 390, height: 844 },
  { name: "rail", width: 700, height: 900 },
  { name: "phone on its side", width: 844, height: 390 },
  { name: "sidebar", width: 1440, height: 900 },
];

const MAIL = {
  id: "e-1",
  gmailId: "g-e-1",
  threadId: null,
  linkedInboxAccountId: null,
  from: "Dana Park <dana@example.com>",
  senderEmail: null,
  trust: null,
  tier: "QUEUE",
  tierReason: null,
  to: "first-user@example.com",
  cc: null,
  subject: "Contract renewal",
  snippet: null,
  date: "2026-12-01T09:00:00.000Z",
  labels: [],
  isRead: true,
  isStarred: false,
  priority: "NORMAL",
  category: null,
  summary: null,
  keyPoints: [],
  actionItems: [],
  sentiment: null,
  needsReply: false,
  attachmentCount: 0,
  attachmentCandidateCount: 0,
  attachmentPendingCount: 0,
  attachmentFallbackCount: 0,
  attachmentUnsupportedCount: 0,
  attachmentCategories: [],
  candidateProfilePreview: null,
  candidateIntake: null,
};

const BODIES: Record<string, unknown> = {
  "/api/today/needs-you": {
    items: [],
    needsYouCount: 0,
    incomplete: [],
    generatedAt: "2026-12-01T09:00:00.000Z",
  },
  "/api/email": { emails: [MAIL], source: "gmail", total: 1, unread: 0, page: 1 },
  "/api/email/inboxes": { inboxes: [] },
  "/api/email/e-1": {
    ...MAIL,
    body: "Hello",
    renderHtml: null,
    unsubscribe: null,
    attachments: [],
  },
  "/api/email/e-1/reader-context": {
    tier: "QUEUE",
    tierReason: null,
    linkedInboxAccountId: null,
    firstContact: false,
    repliedCount: null,
    senderLabel: null,
    newerId: null,
    olderId: null,
  },
  "/api/email/e-1/next": { next: null },
};

type Shell = "new" | "old" | "people";

/** `failFirstListAfterMs`: the first notification list answers 500 after this long. */
async function open(
  page: Page,
  shell: Shell,
  path = "/settings",
  { failFirstListAfterMs }: { failFirstListAfterMs?: number } = {},
) {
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
          shellV3: shell !== "old",
          peopleHome: shell === "people",
        },
      });
    }
    if (path === "/api/notifications") {
      seen.lists += 1;
      if (seen.lists === 1 && failFirstListAfterMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, failFirstListAfterMs));
        return route.fulfill({ status: 500, body: "" });
      }
      return json({ notifications: [], count: 0, unread: 0 });
    }
    return json(BODIES[path] ?? {});
  });
  await page.goto(path);
  return { seen, push: (message: string) => push(message) };
}

const mailChanged = (page: Page) =>
  page.evaluate(() => (window as unknown as { mailChanged: number }).mailChanged);

/** One list, one socket, and each "mail changed" (socket or service worker) passed on once. */
async function expectOneBell(page: Page, { seen, push }: Awaited<ReturnType<typeof open>>) {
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
  await expect.poll(() => mailChanged(page)).toBe(1);
  await page.waitForTimeout(300);
  expect(await mailChanged(page)).toBe(1);

  await page.evaluate(() => {
    navigator.serviceWorker.dispatchEvent(
      new MessageEvent("message", { data: { type: "conversations-updated" } }),
    );
  });
  expect(await mailChanged(page)).toBe(2);
}

for (const shell of ["new", "old", "people"] as const) {
  for (const size of SIZES) {
    test(`one bell runs: ${size.name}, ${shell} shell`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await expectOneBell(page, await open(page, shell));
    });
  }

  test(`one bell runs in the phone's full-screen reader, ${shell} shell`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const opened = await open(page, shell, "/email/e-1?markRead=false");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Contract renewal");
    await expect(page.getByTestId("phone-header")).toBeHidden();
    await expect(page.getByTestId("bottom-tabs")).toBeHidden();
    await expectOneBell(page, opened);
  });

  test(`the phone's bell keeps its socket from the list to a mail, ${shell} shell`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { seen } = await open(page, shell, "/email");
    const header = page.getByTestId("phone-header");
    await page.getByTestId("mail-row").getByText("Dana Park").click();
    await expect(page).toHaveURL(/\/email\/e-1/);
    await expect(header).toBeHidden();

    // A panel left open does not follow the user into the reader.
    await page.goBack();
    await header.getByRole("button", { name: /^Notifications/ }).click();
    const panel = page.getByRole("dialog", { name: "Notifications" });
    await expect(panel).toBeVisible();
    await page.goForward();
    await expect(header).toBeHidden();
    await expect(panel).toBeHidden();

    await page.waitForTimeout(3_000);
    expect(seen).toEqual({ lists: 1, sockets: 1 });
  });
}

// The socket opens at 1.5s: after the first failure, and before the second.
for (const failFirstListAfterMs of [0, 3_000]) {
  test(`a first list that fails after ${failFirstListAfterMs}ms is loaded again on connect`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { seen } = await open(page, "new", "/settings", { failFirstListAfterMs });
    // Well before the one-minute poll.
    await expect.poll(() => seen.lists, { timeout: 10_000 }).toBe(2);
    await page.waitForTimeout(1_500);
    expect(seen).toEqual({ lists: 2, sockets: 1 });
  });
}
