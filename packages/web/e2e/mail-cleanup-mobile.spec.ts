import { expect, type Page, type Request, test } from "@playwright/test";

/**
 * Mail clean-up on a phone (docs/design/mail-cleanup-actions.md, PR3), every
 * API call mocked. With `user.mailCleanup` / `user.mailSpamActions` on: the
 * INFO lane's "Clean up…" runs plan → review → confirm and the notice offers
 * the undo; a row's sheet ends with Report spam then Delete, and Delete goes
 * to POST /api/email/actions with an undo of its batch. With the flags off:
 * none of it shows and Done still posts to /api/email/bulk.
 *
 * CI does not run packages/web/e2e; run it locally (Chromium).
 */

const MINUTE = 60_000;
const HASH = "a".repeat(64);

function user(cleanup: boolean) {
  return {
    id: "user-1",
    email: "first-user@example.com",
    name: "First User",
    plan: "PRO",
    role: "USER",
    googleConnected: true,
    hasAnyMailSource: true,
    unifiedHome: true,
    mailV2: true,
    ...(cleanup ? { mailCleanup: true, mailSpamActions: true } : {}),
  };
}

function mail(id: string, subject: string): Record<string, unknown> {
  return {
    id,
    gmailId: `g-${id}`,
    threadId: `t-${id}`,
    linkedInboxAccountId: null,
    from: "Weekly Digest <news@shop.example>",
    senderEmail: "news@shop.example",
    trust: null,
    tier: "INFO",
    tierReason: null,
    to: "first-user@example.com",
    subject,
    snippet: null,
    date: new Date(Date.now() - 40 * MINUTE).toISOString(),
    labels: ["INBOX"],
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
}

const MAILS = [mail("e-1", "Your receipt"), mail("e-2", "Weekly picks")];

const PLAN = {
  planId: "plan-1",
  action: "trash",
  count: 42,
  idsHash: HASH,
  expiresAt: new Date(Date.now() + 15 * MINUTE).toISOString(),
  topSenders: [{ address: "news@shop.example", count: 40 }],
  sample: [
    {
      id: "e-9",
      from: "Weekly Digest <news@shop.example>",
      subject: "Old newsletter",
      receivedAt: new Date(Date.now() - 40 * 24 * 60 * MINUTE).toISOString(),
    },
  ],
};

interface Mocks {
  posted: Array<{ path: string; body: unknown }>;
  /** Mail the mocked server moved out of the list (until its undo). */
  gone: Set<string>;
}

const LANE = { total: 2, unread: 0, threads: 2 };

const FIXED: Record<string, unknown> = {
  "/api/email/lane-counts": {
    counts: { PUSH: LANE, MEETING: LANE, QUEUE: LANE, INFO: LANE, SILENT: LANE },
  },
  "/api/email/inboxes": { inboxes: [] },
  "/api/email/bulk": { updated: 1, failed: [] },
  "/api/email/actions/plan": { success: true, data: PLAN },
  "/api/email/actions/plans/plan-1/confirm": {
    success: true,
    data: { batchId: "b-plan", status: "DONE", requested: 42, succeeded: 42, failed: [] },
  },
  "/api/notifications": { notifications: [] },
  "/api/notifications/alert-endpoints": { endpoints: [] },
  "/api/chat/conversations": { conversations: [] },
  "/api/chat/pending-actions": { actions: [] },
};

/** The mocked API: the list drops what an action moved, and an undo brings it back. */
function apiBody(path: string, request: Request, cleanup: boolean, mocks: Mocks): unknown {
  if (path in FIXED) return FIXED[path];
  if (path === "/api/auth/me") return { user: user(cleanup) };
  if (path === "/api/email") {
    const emails = MAILS.filter((row) => !mocks.gone.has(String(row.id)));
    return { emails, source: "gmail", total: emails.length, unread: 0, page: 1 };
  }
  if (path === "/api/email/actions" && request.method() === "POST") {
    for (const id of (request.postDataJSON() as { ids: string[] }).ids) mocks.gone.add(id);
    return {
      success: true,
      data: { batchId: "b-row", status: "DONE", requested: 1, succeeded: 1, failed: [] },
    };
  }
  if (path === "/api/email/actions/b-row/undo") {
    mocks.gone.clear();
    return { success: true, data: { batchId: "b-row", restored: 1, failed: [], late: 0 } };
  }
  return {};
}

async function signIn(page: Page, cleanup: boolean): Promise<Mocks> {
  const mocks: Mocks = { posted: [], gone: new Set() };
  await page.addInitScript(() => {
    localStorage.setItem("klorn-token", "test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language: "en" }));
    sessionStorage.setItem(
      "klorn.mailV2.view",
      JSON.stringify({ lane: "INFO", account: "all", filter: "none" }),
    );
  });
  await page.route("**/api/**", (route) => {
    const request: Request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST") {
      mocks.posted.push({ path, body: request.postDataJSON() });
    }
    const body = apiBody(path, request, cleanup, mocks);
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/email");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
  return mocks;
}

test.use({ timezoneId: "Asia/Seoul" });
test.describe.configure({ timeout: 90_000 });

test.describe("phone 393×852", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

  test("INFO lane: Clean up… → review → confirm → undo notice", async ({ page }) => {
    const mocks = await signIn(page, true);
    const open = page.getByRole("button", { name: "Clean up…" });
    await expect(open).toBeVisible();
    const box = await open.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await open.click();

    const sheet = page.getByRole("dialog", { name: "Clean up Info" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Delete" }).click();
    await expect(sheet.getByText(/Gmail empties Trash after 30 days/)).toBeVisible();
    await sheet.getByRole("button", { name: "Review" }).click();

    await expect(sheet.getByText("42 will move to Trash")).toBeVisible();
    await expect(sheet.getByText("news@shop.example")).toBeVisible();
    await expect(sheet.getByText("Old newsletter")).toBeVisible();
    await sheet.getByRole("button", { name: "Move 42 to Trash" }).click();

    await expect(page.getByRole("status").filter({ hasText: "42 moved to Trash" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    expect(mocks.posted.find((post) => post.path === "/api/email/actions/plan")?.body).toEqual({
      action: "trash",
      selector: { lanes: ["INFO"], olderThanDays: 30 },
    });
    expect(
      mocks.posted.find((post) => post.path === "/api/email/actions/plans/plan-1/confirm")?.body,
    ).toEqual({ idsHash: HASH });
  });

  test("row sheet: Report spam, then Delete last; Delete runs on the service and undoes its batch", async ({
    page,
  }) => {
    const mocks = await signIn(page, true);
    await page.getByRole("button", { name: /More actions: Your receipt/ }).click();
    const sheet = page.getByRole("dialog");
    const rows = sheet.getByRole("listitem");
    await expect(rows.last()).toHaveText("Delete");
    await expect(sheet.getByRole("button", { name: "Report spam" })).toBeVisible();
    for (const target of await sheet.getByRole("button").all()) {
      const height = (await target.boundingBox())?.height ?? 0;
      expect(height).toBeGreaterThanOrEqual(44);
    }
    await sheet.getByRole("button", { name: "Delete" }).click();

    await expect(page.getByRole("status").filter({ hasText: "Moved to Trash" })).toBeVisible();
    await expect(page.getByTestId("mail-row").filter({ hasText: "Your receipt" })).toHaveCount(0);
    expect(mocks.posted.find((post) => post.path === "/api/email/actions")?.body).toEqual({
      action: "trash",
      ids: ["e-1"],
    });
    await page.getByRole("button", { name: "Undo" }).click();
    await expect
      .poll(() => mocks.posted.map((post) => post.path))
      .toContain("/api/email/actions/b-row/undo");
    await expect(page.getByTestId("mail-row").filter({ hasText: "Your receipt" })).toHaveCount(1);
  });

  test("flags off: no Clean up…, no Delete in the sheet, Done posts to /api/email/bulk", async ({
    page,
  }) => {
    const mocks = await signIn(page, false);
    await expect(page.getByRole("button", { name: "Clean up…" })).toHaveCount(0);
    await page.getByRole("button", { name: /More actions: Your receipt/ }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Report spam" })).toHaveCount(0);
    await sheet.getByRole("button", { name: /^Done/ }).click();
    await expect.poll(() => mocks.posted.map((post) => post.path)).toContain("/api/email/bulk");
    expect(mocks.posted.some((post) => post.path.startsWith("/api/email/actions"))).toBe(false);
  });
});
