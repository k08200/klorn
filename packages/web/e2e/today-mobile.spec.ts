import type {
  AccountHealthEntry,
  AccountHealthResponse,
  CustomerRepliesResponse,
  InboxOption,
} from "@klorn/contract";
import { expect, type Page, test } from "@playwright/test";

/**
 * Today on a phone (mobile redesign PR2, MB1 "Editorial Brief", LOCKED
 * 2026-11-14). Below 600px Today opens as a brief: the date and the day's
 * meetings, one headline counting the PUSH mail inside Today's 72h window,
 * the next events, a card per PUSH mail that says why it rang, and one quiet
 * line for the lanes Klorn sorted away. 600px and up keep the lanes layout.
 * Signed in with every API call mocked, like navigation.spec.ts; the UI runs
 * in Korean, the locale the board was drawn in.
 */

const MINUTE = 60_000;

const SIGNED_IN_USER = {
  id: "user-1",
  email: "first-user@example.com",
  name: "First User",
  plan: "FREE",
  role: "USER",
  googleConnected: false,
  hasAnyMailSource: true,
  unifiedHome: true,
  mailV2: true,
};

function pushMail(id: string, fields: Record<string, unknown>) {
  return {
    id,
    gmailId: `g-${id}`,
    threadId: `t-${id}`,
    linkedInboxAccountId: null,
    senderEmail: null,
    trust: null,
    tier: "PUSH",
    tierReason: null,
    to: "first-user@example.com",
    snippet: null,
    date: new Date(Date.now() - 20 * MINUTE).toISOString(),
    labels: [],
    isRead: false,
    isStarred: false,
    priority: "HIGH",
    category: null,
    summary: null,
    keyPoints: [],
    actionItems: [],
    sentiment: null,
    needsReply: true,
    attachmentCount: 0,
    attachmentCandidateCount: 0,
    attachmentPendingCount: 0,
    attachmentFallbackCount: 0,
    attachmentUnsupportedCount: 0,
    attachmentCategories: [],
    candidateProfilePreview: null,
    candidateIntake: null,
    ...fields,
  };
}

const PUSH_MAIL = [
  pushMail("e-1", {
    from: "Dana Park <dana@example.com>",
    subject: "Contract renewal",
    tierReason: "Deadline today",
    v3: {
      policyVersion: "v3.1",
      rank: null,
      held: false,
      due: null,
      threadTurn: "mine_to_reply",
      reasons: [
        {
          code: "ask",
          fact: null,
          evidence: "Please sign by 5pm today",
          evidenceIn: "body",
          params: {},
        },
      ],
    },
  }),
  pushMail("e-2", {
    from: "Min Lee <min@example.com>",
    subject: "Q4 budget",
    tierReason: "Your manager asked for a reply",
  }),
];

function calendarEvents() {
  const at = (offsetMin: number) => new Date(Date.now() + offsetMin * MINUTE).toISOString();
  return [
    {
      id: "c-1",
      title: "Weekly planning",
      startTime: at(-30),
      endTime: at(30),
      location: null,
      allDay: false,
    },
    {
      id: "c-2",
      title: "Design review",
      startTime: at(60),
      endTime: at(90),
      location: null,
      allDay: false,
    },
    {
      id: "c-3",
      title: "Partner call",
      startTime: at(120),
      endTime: at(150),
      location: null,
      allDay: false,
    },
  ];
}

const LANE_COUNTS = {
  counts: {
    PUSH: { total: 5, unread: 2, threads: 5 },
    MEETING: { total: 1, unread: 0, threads: 1 },
    QUEUE: { total: 20, unread: 3, threads: 14 },
    INFO: { total: 9, unread: 0, threads: 9 },
    SILENT: { total: 30, unread: 0, threads: 30 },
  },
};

function emailList(url: URL) {
  const tier = url.searchParams.get("tier");
  const empty = { emails: [], source: "gmail", total: 0, unread: 0, page: 1 };
  if (tier === "PUSH" && url.searchParams.get("window") === "today") {
    return { ...empty, emails: PUSH_MAIL, total: PUSH_MAIL.length, unread: 2 };
  }
  return empty;
}

interface AccountFixture {
  /** The primary Google grant; false drops the primary row from the accounts. */
  googleConnected: boolean;
  inboxes: InboxOption[];
}

const NO_ACCOUNTS: AccountFixture = { googleConnected: false, inboxes: [] };

async function openToday(
  page: Page,
  customerReplies: () => CustomerRepliesResponse = () => ({
    replies: [],
    gmailCheckIncomplete: false,
    nextCursor: null,
  }),
  accounts: AccountFixture = NO_ACCOUNTS,
  accountHealth: () => AccountHealthResponse = () => ({ accounts: [] }),
  language = "ko",
) {
  await page.addInitScript(() => {
    localStorage.setItem("klorn-token", "test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language: "ko" }));
  });
  if (language !== "ko") {
    // Runs after the script above, so this language wins.
    await page.addInitScript((lang) => {
      localStorage.setItem("klorn-profile", JSON.stringify({ language: lang }));
    }, language);
  }
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const bodies: Record<string, () => unknown> = {
      "/api/auth/me": () => ({
        user: { ...SIGNED_IN_USER, googleConnected: accounts.googleConnected },
      }),
      "/api/auth/init-sync": () => ({ synced: true, calendar: 0, contacts: 0, emails: 0 }),
      "/api/email": () => emailList(url),
      "/api/email/inboxes": () => ({
        inboxes: accounts.inboxes,
        companyDomains: [],
        priorities: null,
      }),
      "/api/email/accounts/health": accountHealth,
      "/api/email/lane-counts": () => LANE_COUNTS,
      "/api/inbox/customer-replies": customerReplies,
      "/api/calendar": () => ({ events: calendarEvents() }),
      "/api/notifications": () => ({ notifications: [] }),
      "/api/notifications/alert-endpoints": () => ({ endpoints: [] }),
      "/api/chat/conversations": () => ({ conversations: [] }),
      "/api/chat/pending-actions": () => ({ actions: [] }),
      "/api/commitments": () => ({ commitments: [] }),
      "/api/briefing/status": () => ({
        date: new Date().toISOString().slice(0, 10),
        generated: false,
        note: null,
        notification: null,
        push: {
          state: "none",
          reason: null,
          deliveryId: null,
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
      }),
    };
    const body = bodies[url.pathname]?.() ?? {};
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/today");
  await expect(page.locator("#main")).toBeVisible();
}

function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return root.scrollWidth - window.innerWidth;
  });
}

async function expectTarget(page: Page, name: string, index = 0) {
  const box = await page
    .getByTestId("brief-card")
    .nth(index)
    .getByRole("button", { name })
    .boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
}

test.use({ timezoneId: "Asia/Seoul" });

test.describe("phone 393×852", () => {
  test.use({ viewport: { width: 393, height: 852 } });

  for (const [language, day] of [
    ["ko", "2026년 12월 10일"],
    ["en", "Dec 10, 2026"],
  ] as const) {
    test(`shows the day and no hour when the mail names none (${language})`, async ({ page }) => {
      await openToday(
        page,
        () => ({
          replies: [
            {
              emailId: "by-today",
              threadKey: "by-today",
              from: "Dana Park <dana@example.com>",
              subject: "Menu boards",
              reason: "Please reply by today.",
              deadline: "today",
              dueAt: "2026-12-10T14:59:00.000Z",
              dueTimeKnown: false,
              overdue: false,
            },
          ],
          gmailCheckIncomplete: false,
          nextCursor: null,
        }),
        NO_ACCOUNTS,
        () => ({ accounts: [] }),
        language,
      );
      const due = page.locator('time[datetime="2026-12-10T14:59:00.000Z"]');
      await expect(due).toHaveText(day);
    });
  }

  test("shows an ET deadline on the Seoul clock and keeps the quote open until it is delivered", async ({
    page,
  }) => {
    // 5pm ET on Dec 10 is 22:00 UTC, which is 07:00 on Dec 11 in Seoul.
    const reply = {
      emailId: "quote-request",
      threadKey: "quote-thread",
      from: "Dana Park <dana@example.com>",
      subject: "Quote request",
      reason: "Please send the quote by 5pm ET.",
      deadline: "5pm ET",
      dueAt: "2026-12-10T22:00:00.000Z",
      overdue: false,
    };
    let stage: "open" | "acknowledged" | "delivered" = "open";
    await openToday(page, () => ({
      replies:
        stage === "open"
          ? [reply]
          : stage === "acknowledged"
            ? [{ ...reply, quoteStatus: "awaitingQuote" as const }]
            : [],
      gmailCheckIncomplete: false,
      nextCursor: null,
    }));
    const section = page.getByRole("region", { name: "오늘 답장할 고객" });
    const link = section.getByRole("link");
    await expect(section.getByText(reply.reason)).toBeVisible();
    await expect(section.getByText("오늘 마감", { exact: false })).toBeVisible();
    await expect(link).toHaveAttribute("href", /quote-request.*focus=reply/);

    // The sender's own wording stays visible next to the viewer's clock.
    await expect(section.getByText(reply.deadline, { exact: true })).toBeVisible();
    const due = section.locator("time");
    await expect(due).toHaveAttribute("datetime", reply.dueAt);
    await expect(due).toContainText("12월 11일");
    await expect(due).toContainText("7:00");
    await expect(due).toHaveText(/GMT\+9|KST/);
    await expect(due).not.toContainText("12월 10일");
    await expect(section.getByText("견적 요청됨, 아직 보내지 않음")).toHaveCount(0);

    // The reply went out but the quote is still owed: the row stays.
    stage = "acknowledged";
    await page.evaluate(() => window.dispatchEvent(new Event("conversations-updated")));
    await expect(section.getByText("견적 요청됨, 아직 보내지 않음")).toBeVisible();
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("href", /quote-request.*focus=reply/);
    await expect(section.getByText(reply.deadline, { exact: true })).toBeVisible();
    await expect(due).toHaveAttribute("datetime", reply.dueAt);

    // The quote is delivered: the row leaves.
    stage = "delivered";
    await page.evaluate(() => window.dispatchEvent(new Event("conversations-updated")));
    await expect(link).toHaveCount(0);
    await expect(section.getByText("오늘까지 답장해야 할", { exact: false })).toBeVisible();
  });

  test("headline counts Today's PUSH, cards say why, targets are 44px", async ({ page }) => {
    await openToday(page);
    const brief = page.getByTestId("today-brief");

    await expect(brief.getByRole("heading", { level: 1 })).toHaveText("지금 2건이 기다려요");
    await expect(page.getByTestId("brief-eyebrow")).toContainText("회의 3");

    const strip = page.getByTestId("brief-next-strip");
    await expect(strip).toBeVisible();
    await expect(strip.getByRole("listitem")).toHaveCount(3);
    await expect(strip.getByRole("listitem").first()).toContainText("지금");
    await expect(strip.getByRole("listitem").first()).toContainText("Weekly planning");
    await expect(strip.getByRole("listitem").nth(1)).toContainText("Design review");
    await expect(page.getByTestId("brief-next-line")).toHaveCount(0);

    const cards = page.getByTestId("brief-card");
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toContainText("Dana Park");
    await expect(cards.nth(1)).toContainText("Min Lee");
    // Verified evidence is a quote; the judge's own text is Klorn's call.
    await expect(cards.nth(0).getByTestId("brief-why")).toHaveText("“Please sign by 5pm today”");
    await expect(cards.nth(1).getByTestId("brief-why")).toHaveText(
      "Klorn 판단 · Your manager asked for a reply",
    );
    await expect(cards.nth(0)).toContainText("Contract renewal");
    await expect(cards.nth(0)).toContainText("Push");

    const reply = cards.nth(0).getByRole("link", { name: "답장" });
    const replyBox = await reply.boundingBox();
    expect(replyBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expect(reply).toHaveAttribute("href", /\/email\/e-1\?.*focus=reply/);
    await expectTarget(page, "나중에", 0);
    await expectTarget(page, "나중에", 1);

    const quiet = page.getByTestId("brief-quiet");
    await expect(quiet).toContainText("조용히 정리됨");
    await expect(quiet).toContainText("Queue 14");
    await expect(quiet).toContainText("Info 9");
    await expect(quiet).toContainText("Silent 30");

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });

  test("Later on a card sends the existing reminder request", async ({ page }) => {
    await openToday(page);
    const later = page.waitForRequest(
      (req) => req.method() === "POST" && new URL(req.url()).pathname === "/api/email/e-2/later",
    );
    await page.getByTestId("brief-card").nth(1).getByRole("button", { name: "나중에" }).click();
    await later;
  });
});

test.describe("tiny 344×882 (Fold cover)", () => {
  test.use({ viewport: { width: 344, height: 882 } });

  test("one-line next event and an icon-only Later", async ({ page }) => {
    await openToday(page);
    await expect(page.getByTestId("today-brief").getByRole("heading", { level: 1 })).toHaveText(
      "지금 2건이 기다려요",
    );
    await expect(page.getByTestId("brief-next-strip")).toHaveCount(0);
    const line = page.getByTestId("brief-next-line");
    await expect(line).toContainText("다음 ·");
    await expect(line).toContainText("Design review");

    const later = page.getByTestId("brief-card").first().getByRole("button", { name: "나중에" });
    await expect(later).toHaveAttribute("aria-label", "나중에");
    expect((await later.innerText()).trim()).toBe("");
    await expectTarget(page, "나중에", 0);

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });
});

for (const width of [840, 1180]) {
  test.describe(`wide ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("keeps the lanes layout without overflow", async ({ page }) => {
      await openToday(page);
      await expect(page.locator("#today-lane-PUSH")).toBeVisible();
      await expect(page.getByTestId("today-brief")).toHaveCount(0);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    });
  });
}

/**
 * Customer replies name the mailbox a request arrived in only when the reply
 * says so and that mailbox is connected: the primary Gmail (null id) and a
 * linked Gmail by id. An older payload without the field and an id that is not
 * among the accounts show no mailbox line rather than a guessed one.
 */
const MAILBOX_ACCOUNTS: AccountFixture = {
  googleConnected: true,
  inboxes: [
    {
      id: null,
      email: "owner@example.com",
      kind: "primary",
      needsReconnect: false,
      provider: "GOOGLE",
      purpose: null,
    },
    {
      id: "linked-gmail",
      email: "sales@example.com",
      kind: "linked",
      needsReconnect: false,
      provider: "GOOGLE",
      purpose: null,
    },
  ],
};

function mailboxReply(
  index: number,
  subject: string,
  source: { linkedInboxAccountId?: string | null },
) {
  return {
    emailId: `mailbox-${index}`,
    threadKey: `mailbox-thread-${index}`,
    from: `Customer ${index} <customer${index}@example.com>`,
    subject,
    reason: `회신 요청 ${index}`,
    deadline: "오늘 오후 5시",
    dueAt: `2026-12-10T0${index}:00:00.000Z`,
    overdue: false,
    ...source,
  };
}

const MAILBOX_REPLIES = [
  mailboxReply(1, "Primary request", { linkedInboxAccountId: null }),
  mailboxReply(2, "Linked request", { linkedInboxAccountId: "linked-gmail" }),
  mailboxReply(3, "Legacy request", {}),
  mailboxReply(4, "Unknown request", { linkedInboxAccountId: "removed-account" }),
];

for (const viewport of [
  { name: "phone", width: 393, height: 852 },
  { name: "desktop", width: 1180, height: 900 },
]) {
  test.describe(`customer reply mailbox on ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("labels primary and linked Gmail, never guesses a missing or unknown one", async ({
      page,
    }) => {
      await openToday(
        page,
        () => ({ replies: MAILBOX_REPLIES, gmailCheckIncomplete: false, nextCursor: null }),
        MAILBOX_ACCOUNTS,
      );
      const section = page.getByRole("region", { name: "오늘 답장할 고객" });
      const row = (subject: string) => section.getByRole("listitem").filter({ hasText: subject });

      await expect(row("Primary request").getByTestId("customer-reply-mailbox")).toHaveText(
        "owner@example.com 계정으로 수신",
      );
      await expect(row("Linked request").getByTestId("customer-reply-mailbox")).toHaveText(
        "sales@example.com 계정으로 수신",
      );
      await expect(row("Legacy request")).toBeVisible();
      await expect(row("Legacy request").getByTestId("customer-reply-mailbox")).toHaveCount(0);
      await expect(row("Unknown request")).toBeVisible();
      await expect(row("Unknown request").getByTestId("customer-reply-mailbox")).toHaveCount(0);
      await expect(section.getByTestId("customer-reply-mailbox")).toHaveCount(2);
      await expect(section.getByText("계정으로 수신", { exact: false })).toHaveCount(2);
    });
  });
}

/**
 * Today's connected accounts state each account's own sync from
 * GET /api/email/accounts/health, matched to the account by its id (null for
 * the primary Gmail), never by array position: the health rows arrive in the
 * reverse order of the inboxes. A primary that never synced says it is waiting
 * for its first sync and shows no time; a synced account shows its own last
 * success as an exact time[datetime]. A health row for an account that is not
 * connected any more is ignored. Every response is mocked; no credentials.
 */
function healthEntry(
  fields: Pick<AccountHealthEntry, "id" | "email" | "kind"> & Partial<AccountHealthEntry>,
): AccountHealthEntry {
  return {
    provider: "GOOGLE",
    status: "ok",
    lastSyncedAt: null,
    errorCode: null,
    errorAt: null,
    action: null,
    ...fields,
  };
}

/** A whole-second ISO time `minutesAgo` before now, so the datetime is exact. */
function syncedMinutesAgo(minutesAgo: number): string {
  const at = new Date(Date.now() - minutesAgo * MINUTE);
  at.setUTCMilliseconds(0);
  return at.toISOString();
}

/**
 * A clean quote request without a readable deadline (no quoteStatus) needs
 * review: it links to the original mail, keeps its linked Gmail, and takes a
 * deadline typed in the browser's zone (Asia/Seoul, no DST). The PATCH carries
 * the exact UTC instant; the refetch returns it as a dated row. Fixed dates
 * only: nothing depends on the real clock. English strings from en.ts.
 */
test.describe("undated quote deadline on phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, timezoneId: "Asia/Seoul" });

  test("sets a deadline on an undated Gmail quote and shows the dated row", async ({ page }) => {
    // 5:00 PM on Dec 10, 2026 in Seoul (UTC+9) is 08:00 UTC.
    const wallTime = "2026-12-10T17:00";
    const dueAt = "2026-12-10T08:00:00.000Z";
    const quote = {
      emailId: "undated-quote",
      threadKey: "undated-quote-thread",
      from: "Dana Park <dana@example.com>",
      subject: "Quote for 40 chairs",
      reason: "Please send a quote for 40 chairs.",
      linkedInboxAccountId: "linked-gmail",
    };
    let saved = false;
    await openToday(
      page,
      (): CustomerRepliesResponse =>
        saved
          ? {
              replies: [{ ...quote, deadline: "2026-12-10 17:00", dueAt, overdue: true }],
              gmailCheckIncomplete: false,
              nextCursor: null,
            }
          : { replies: [], undatedQuotes: [quote], gmailCheckIncomplete: false, nextCursor: null },
      MAILBOX_ACCOUNTS,
      undefined,
      "en",
    );
    // Registered after openToday's catch-all, so it handles the PATCH first.
    await page.route("**/api/inbox/customer-replies/undated-quote/deadline", (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      saved = true;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ emailId: quote.emailId, dueAt }),
      });
    });

    const section = page.getByRole("region", { name: "Customers to reply to today" });
    const row = section.getByRole("listitem").filter({ hasText: quote.subject });
    await expect(row.getByText("Deadline needs review", { exact: true })).toBeVisible();
    await expect(row.getByText("Quote requested, not sent yet")).toHaveCount(0);
    await expect(row.getByRole("link")).toHaveAttribute(
      "href",
      "/email/undated-quote?markRead=false&queue=all&focus=reply",
    );
    await expect(row.getByTestId("customer-reply-mailbox")).toHaveText(
      "Arrived in sales@example.com",
    );
    await expect(row.locator("time")).toHaveCount(0);

    await row.getByRole("button", { name: "Set deadline" }).click();
    const input = row.getByLabel("Deadline date and time");
    await expect(input).toBeFocused();
    await expect(row.getByText("Time zone: Asia/Seoul", { exact: true })).toBeVisible();
    await input.fill(wallTime);
    const patch = page.waitForRequest(
      (req) =>
        req.method() === "PATCH" &&
        new URL(req.url()).pathname === "/api/inbox/customer-replies/undated-quote/deadline",
    );
    await row.getByRole("button", { name: "Save" }).click();
    // Read the body from the request itself: it is seen before the route handler runs.
    expect((await patch).postDataJSON()).toEqual({ dueAt });

    // The refetch turns the row into a dated one, still on the linked Gmail.
    await expect(section.getByText("Deadline needs review", { exact: true })).toHaveCount(0);
    const dated = section.getByRole("listitem").filter({ hasText: quote.subject });
    await expect(dated).toHaveCount(1);
    await expect(dated.locator("time")).toHaveAttribute("datetime", dueAt);
    await expect(dated).toContainText("Overdue");
    await expect(dated.getByText("2026-12-10 17:00", { exact: true })).toBeVisible();
    await expect(dated.getByTestId("customer-reply-mailbox")).toHaveText(
      "Arrived in sales@example.com",
    );
    await expect(dated.getByRole("link")).toHaveAttribute(
      "href",
      "/email/undated-quote?markRead=false&queue=all&focus=reply",
    );

    const notice = section.getByTestId("customer-reply-deadline-saved");
    const when = (await dated.locator("time").innerText()).trim();
    await expect(notice).toContainText(`Deadline saved: ${when}.`);
    await expect(notice).toBeFocused();
  });
});

const ACCOUNTS_LABEL = "연결된 계정";
const PENDING_LABEL = "첫 동기화 대기 중";
const SYNCED_LABEL = "동기화됨";
/** accountHealth.status.reconnect or today.accounts.reconnect in Korean. */
const RECONNECT_LABEL = /다시 연결 필요|재연결 필요/;

for (const viewport of [
  { name: "phone", width: 393, height: 852 },
  { name: "desktop", width: 1180, height: 900 },
]) {
  test.describe(`account sync on ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("each account shows its own sync, and a refetch moves each one on its own", async ({
      page,
    }) => {
      const linkedSyncedAt = syncedMinutesAgo(7);
      const ownerSyncedAt = syncedMinutesAgo(2);
      expect(ownerSyncedAt).not.toBe(linkedSyncedAt);

      const accounts: AccountFixture = {
        googleConnected: true,
        inboxes: MAILBOX_ACCOUNTS.inboxes.map((inbox) => ({ ...inbox })),
      };
      const stale = healthEntry({
        id: "removed-account",
        email: "former@example.com",
        kind: "linked",
        lastSyncedAt: syncedMinutesAgo(30),
      });
      let health: AccountHealthResponse = {
        // Reverse of the inboxes' order on purpose, plus a stale unknown entry.
        accounts: [
          healthEntry({
            id: "linked-gmail",
            email: "sales@example.com",
            kind: "linked",
            status: "ok",
            lastSyncedAt: linkedSyncedAt,
          }),
          healthEntry({
            id: null,
            email: "owner@example.com",
            kind: "primary",
            status: "pending",
            lastSyncedAt: null,
          }),
          stale,
        ],
      };

      await openToday(
        page,
        () => ({ replies: [], gmailCheckIncomplete: false, nextCursor: null }),
        accounts,
        () => health,
      );

      const region = page
        .getByRole("region", { name: ACCOUNTS_LABEL, exact: true })
        .or(page.getByRole("navigation", { name: ACCOUNTS_LABEL, exact: true }));
      const row = (email: string) => region.getByRole("listitem").filter({ hasText: email });
      const owner = row("owner@example.com");
      const linked = row("sales@example.com");

      await expect(region).toBeVisible();
      await expect(owner).toBeVisible();
      await expect(owner).toContainText(PENDING_LABEL);
      await expect(owner.locator("time")).toHaveCount(0);
      await expect(linked).toBeVisible();
      await expect(linked).not.toContainText(PENDING_LABEL);
      await expect(linked.locator("time")).toHaveCount(1);
      await expect(linked.locator("time")).toHaveAttribute("datetime", linkedSyncedAt);
      await expect(region.getByText("former@example.com")).toHaveCount(0);
      await expect(region.locator(`time[datetime="${stale.lastSyncedAt}"]`)).toHaveCount(0);

      // The refetch: the linked Gmail lost its grant but keeps its last success;
      // the owner finished its first sync at a different time.
      accounts.inboxes = accounts.inboxes.map((inbox) =>
        inbox.id === "linked-gmail" ? { ...inbox, needsReconnect: true } : inbox,
      );
      health = {
        accounts: [
          healthEntry({
            id: "linked-gmail",
            email: "sales@example.com",
            kind: "linked",
            status: "reconnect",
            lastSyncedAt: linkedSyncedAt,
            errorCode: "auth",
            errorAt: syncedMinutesAgo(1),
            action: "reconnect",
          }),
          healthEntry({
            id: null,
            email: "owner@example.com",
            kind: "primary",
            status: "ok",
            lastSyncedAt: ownerSyncedAt,
          }),
          stale,
        ],
      };
      await page.reload();
      await expect(page.locator("#main")).toBeVisible();

      await expect(owner).not.toContainText(PENDING_LABEL);
      await expect(owner).toContainText(SYNCED_LABEL);
      await expect(owner.locator("time")).toHaveCount(1);
      await expect(owner.locator("time")).toHaveAttribute("datetime", ownerSyncedAt);

      await expect(linked).toContainText(RECONNECT_LABEL);
      await expect(linked.locator("time")).toHaveCount(1);
      await expect(linked.locator("time")).toHaveAttribute("datetime", linkedSyncedAt);
      await expect(linked.getByRole("link").first()).toHaveAttribute(
        "href",
        "/settings/accounts#account-google",
      );

      await expect(region.getByText("former@example.com")).toHaveCount(0);
    });

    test("a revoked primary Gmail still shows reconnect beside a synced linked Gmail", async ({
      page,
    }) => {
      const ownerSyncedAt = syncedMinutesAgo(45);
      const linkedSyncedAt = syncedMinutesAgo(3);
      expect(ownerSyncedAt).not.toBe(linkedSyncedAt);

      // auth/me says googleConnected=false, so the primary is not among the
      // connected accounts; the linked Gmail keeps hasAnyMailSource true.
      await openToday(
        page,
        () => ({ replies: [], gmailCheckIncomplete: false, nextCursor: null }),
        { ...MAILBOX_ACCOUNTS, googleConnected: false },
        () => ({
          accounts: [
            healthEntry({
              id: null,
              email: "owner@example.com",
              kind: "primary",
              status: "reconnect",
              lastSyncedAt: ownerSyncedAt,
              errorCode: "auth",
              errorAt: syncedMinutesAgo(10),
              action: "reconnect",
            }),
            healthEntry({
              id: "linked-gmail",
              email: "sales@example.com",
              kind: "linked",
              status: "ok",
              lastSyncedAt: linkedSyncedAt,
            }),
          ],
        }),
      );

      const region = page
        .getByRole("region", { name: ACCOUNTS_LABEL, exact: true })
        .or(page.getByRole("navigation", { name: ACCOUNTS_LABEL, exact: true }));
      const row = (email: string) => region.getByRole("listitem").filter({ hasText: email });
      const owner = row("owner@example.com");
      const linked = row("sales@example.com");

      await expect(region).toBeVisible();
      await expect(owner).toBeVisible();
      await expect(owner).toContainText(RECONNECT_LABEL);
      await expect(owner.getByRole("link").first()).toHaveAttribute(
        "href",
        "/settings/accounts#account-connections",
      );

      await expect(linked).toBeVisible();
      await expect(linked).toContainText(SYNCED_LABEL);
      await expect(linked).not.toContainText(RECONNECT_LABEL);
      await expect(linked.locator("time")).toHaveCount(1);
      await expect(linked.locator("time")).toHaveAttribute("datetime", linkedSyncedAt);
    });
  });
}

test("a Naver customer answered in another app can be marked done, and brought back", async ({
  page,
}) => {
  const open = {
    ...mailboxReply(1, "Banner price", { linkedInboxAccountId: "removed-account" }),
    canMarkDone: true,
  };
  let done = false;
  const bodies: unknown[] = [];
  await openToday(page, () => ({
    replies: done ? [] : [open],
    gmailCheckIncomplete: false,
    nextCursor: null,
  }));
  await page.route("**/api/inbox/customer-replies/mailbox-1/done", (route) => {
    const body = route.request().postDataJSON() as { done: boolean };
    bodies.push(body);
    done = body.done;
    return route.fulfill({ json: { emailId: "mailbox-1", done } });
  });
  const section = page.getByRole("region", { name: "오늘 답장할 고객" });
  await expect(section.getByText("다른 앱에서 답장했나요?")).toBeVisible();
  await section.getByRole("button", { name: "완료로 표시" }).click();
  await expect(section.getByRole("listitem")).toHaveCount(0);
  await expect(section.getByTestId("customer-reply-closed")).toContainText("Customer 1");
  await section.getByRole("button", { name: "되돌리기" }).click();
  await expect(section.getByRole("listitem").filter({ hasText: "Banner price" })).toBeVisible();
  await expect(section.getByTestId("customer-reply-closed")).toHaveCount(0);
  expect(bodies).toEqual([{ done: true }, { done: false }]);
});

test("a Gmail thread Klorn could not prove answered can be marked done, and brought back", async ({
  page,
}) => {
  const open = {
    ...mailboxReply(1, "Banner price", { linkedInboxAccountId: "linked-gmail" }),
    quoteStatus: "awaitingQuote" as const,
    canMarkDone: true,
    doneScope: "thread" as const,
  };
  let done = false;
  const bodies: unknown[] = [];
  await openToday(page, () => ({
    replies: done ? [] : [open],
    gmailCheckIncomplete: false,
    nextCursor: null,
  }));
  await page.route("**/api/inbox/customer-replies/mailbox-1/done", (route) => {
    const body = route.request().postDataJSON() as { done: boolean };
    bodies.push(body);
    done = body.done;
    return route.fulfill({ json: { emailId: "mailbox-1", done } });
  });
  const section = page.getByRole("region", { name: "오늘 답장할 고객" });
  // Gmail shows replies from any app, so the IMAP question would be wrong here.
  await expect(section.getByText("이미 처리했나요?")).toBeVisible();
  await expect(section.getByText("다른 앱에서 답장했나요?")).toHaveCount(0);
  await section.getByRole("button", { name: "완료로 표시" }).click();
  await expect(section.getByRole("listitem")).toHaveCount(0);
  await expect(section.getByTestId("customer-reply-closed")).toContainText("Customer 1");
  await section.getByRole("button", { name: "되돌리기" }).click();
  await expect(section.getByRole("listitem").filter({ hasText: "Banner price" })).toBeVisible();
  expect(bodies).toEqual([{ done: true }, { done: false }]);
});
