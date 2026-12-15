import { expect, type Page, test } from "@playwright/test";

/**
 * /inbox, the Approvals queue with UNIFIED_HOME off: the layout and sections of
 * the 2026-07-22 rebuild (#943) and what each shows with and without data. The
 * API is mocked, so no account is created.
 */

const APPROVAL = {
  id: "act-1",
  conversationId: "c-1",
  conversationTitle: "Term sheet reply",
  status: "PENDING",
  toolName: "send_email",
  toolArgs: "{}",
  preview: null,
  targetLabel: null,
  reasoning: null,
  result: null,
  createdAt: "2026-11-30T08:00:00.000Z",
};

const COMMITMENT = {
  id: "cm-1",
  title: "Send the signed NDA",
  description: null,
  status: "OPEN",
  kind: "DELIVERABLE",
  owner: "USER",
  dueAt: null,
  dueText: null,
  sourceType: "EMAIL",
  confidence: 0.9,
  createdAt: "2026-11-30T08:00:00.000Z",
};

const REPLY_NEEDED = {
  id: "e-1",
  subject: "Can you confirm Friday?",
  from: "Dana Park <dana@example.com>",
  snippet: "Does 10am still work?",
  needsReplyReason: null,
  needsReplyConfidence: 0.9,
  receivedAt: "2026-11-30T08:00:00.000Z",
};

interface InboxData {
  actions?: unknown[];
  commitments?: unknown[];
  replyNeeded?: unknown[];
}

/** A signed-in user with mail. Returns the calls the page made, as "METHOD /path". */
async function openInbox(page: Page, data: InboxData = {}) {
  const calls: string[] = [];
  await page.addInitScript(() => localStorage.setItem("klorn-token", "e2e-test-token"));
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    calls.push(`${request.method()} ${path}`);
    const bodies: Record<string, unknown> = {
      "/api/auth/me": {
        user: {
          id: "u1",
          email: "jane@example.com",
          name: "Jane Doe",
          plan: "FREE",
          role: "USER",
          googleConnected: false,
          hasAnyMailSource: true,
        },
      },
      "/api/chat/pending-actions": { actions: data.actions ?? [] },
      "/api/commitments": { commitments: data.commitments ?? [] },
      "/api/inbox/reply-needed": { emails: data.replyNeeded ?? [] },
      "/api/inbox/summary": { top3: [], today: { events: [], overdueTasks: [], todayTasks: [] } },
      "/api/notifications": { notifications: [] },
      "/api/pmf/eligible": { eligible: false },
    };
    return route.fulfill({ json: bodies[path] ?? {} });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  return calls;
}

const queue = (page: Page) => page.getByRole("region", { name: "Approval queue" });

test("a signed-out visitor is sent to sign-in", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.goto("/inbox");
  await expect(page).toHaveURL(/\/login\?next=%2Finbox/);
});

test.describe("Approvals layout", () => {
  test("greets the user by first name", async ({ page }) => {
    await openInbox(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      /^Good (morning|afternoon|evening), Jane$/,
    );
  });

  test("a wide screen puts the queue left of the side column", async ({ page }) => {
    await openInbox(page, { actions: [APPROVAL], replyNeeded: [REPLY_NEEDED] });
    const main = await queue(page).boundingBox();
    const side = await page.getByRole("region", { name: "Reply needed" }).boundingBox();
    if (!main || !side) throw new Error("a column is missing");
    expect(side.x).toBeGreaterThanOrEqual(main.x + main.width);
    expect(main.width).toBeGreaterThan(side.width);
  });
});

test.describe("Approvals sections", () => {
  test("a pending approval is listed with its actions", async ({ page }) => {
    await openInbox(page, { actions: [APPROVAL] });
    await expect(queue(page).getByRole("heading", { name: "Decisions" })).toBeVisible();
    await expect(queue(page).getByText("1 pending")).toBeVisible();
    const card = queue(page).getByRole("article").filter({ hasText: "Term sheet reply" });
    for (const name of ["Act now", "Skip", "Snooze 1h"]) {
      await expect(card.getByRole("button", { name })).toBeVisible();
    }
  });

  test("with nothing to approve, the queue says so", async ({ page }) => {
    await openInbox(page);
    await expect(queue(page).getByText("All clear")).toBeVisible();
    await expect(queue(page).getByRole("heading", { name: "Decisions" })).toHaveCount(0);
  });

  test("Reply Needed lists mail waiting on the user", async ({ page }) => {
    await openInbox(page, { replyNeeded: [REPLY_NEEDED] });
    const section = page.getByRole("region", { name: "Reply needed" });
    await expect(section.getByRole("heading", { name: "Reply Needed" })).toBeVisible();
    await expect(section.getByText("Can you confirm Friday?")).toBeVisible();
  });

  test("Reply Needed is hidden when no mail needs a reply", async ({ page }) => {
    const calls = await openInbox(page);
    await expect(queue(page).getByText("All clear")).toBeVisible();
    await expect.poll(() => calls).toContain("GET /api/inbox/reply-needed");
    await expect(page.getByRole("region", { name: "Reply needed" })).toHaveCount(0);
  });

  test("Commitments lists confident ones only", async ({ page }) => {
    const unsure = { ...COMMITMENT, id: "cm-2", title: "Maybe call Sam", confidence: 0.4 };
    await openInbox(page, { commitments: [COMMITMENT, unsure] });
    const section = page.getByRole("region", { name: "Commitments" });
    await expect(section.getByText("Send the signed NDA")).toBeVisible();
    await expect(section.getByText("Maybe call Sam")).toHaveCount(0);
  });

  test("the side column links to the lanes, the receipt and the full briefing", async ({
    page,
  }) => {
    await openInbox(page);
    const links = page
      .getByRole("navigation")
      .filter({ has: page.getByRole("link", { name: /Full briefing/ }) })
      .last();
    for (const [name, href] of [
      [/^Lanes/, "/inbox/firewall"],
      [/^Today's receipt/, "/inbox/receipt"],
      [/^Full briefing/, "/briefing"],
    ] as const) {
      await expect(links.getByRole("link", { name })).toHaveAttribute("href", href);
    }
  });

  test("Refresh pulls new mail, then reads the queue again", async ({ page }) => {
    const calls = await openInbox(page);
    await expect(queue(page).getByText("All clear")).toBeVisible();
    calls.length = 0;
    // The phone layout has its own Refresh, hidden at this width.
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => calls).toContain("POST /api/email/sync");
    await expect
      .poll(() => calls.slice(calls.indexOf("POST /api/email/sync")))
      .toContain("GET /api/chat/pending-actions");
  });
});
