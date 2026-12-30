/**
 * The founder's 2026-12-18 review of the v3 shell, every API call mocked:
 * row menus paint above later rows, the week view opens on the working day
 * and fits it, the Assistant is a labelled sidebar row, and a long message in
 * its composer stays readable. FOUNDER_UX_SHOTS_DIR saves screenshots.
 */
import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_ON,
  listMail,
  mailbox,
  settle,
  signIn,
  test,
} from "./support/mail-cleanup";

const SHOTS = process.env.FOUNDER_UX_SHOTS_DIR ?? null;

/** The v3 shell, mail, calendar and assistant flags as /me sends them. */
const V3 = {
  ...FLAGS_ON,
  mailSpamActions: false,
  shellV3: true,
  mailV3: true,
  calendarV2: true,
  chatPanelV2: true,
  composeV2: true,
} as unknown as typeof FLAGS_ON;

const ROWS = Array.from({ length: 14 }, (_, i) =>
  listMail(`e-${i + 1}`, `Mail subject number ${i + 1}`, {
    tier: "PUSH",
    from: `Sender ${i + 1} <s${i + 1}@example.com>`,
    snippet: "A preview line that runs long enough to sit under the next row's menu",
    isRead: i % 3 !== 0,
  }),
);

async function snap(page: Page, name: string) {
  if (!SHOTS) return;
  await settle(page);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test("row menus paint above the rows below them", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const box = mailbox(ROWS);
  await signIn(page, { flags: V3, handler: box.handler, lane: "PUSH" });
  await page.goto("/email");
  const row = page.getByTestId("mail-row").nth(2);
  await expect(row).toBeVisible();
  await row.hover();
  await row.getByRole("button", { name: /more/i }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await snap(page, "mail-row-menu");
  // The menu's centre is hit-tested to the menu, not to a row painted over it.
  const hit = await menu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height - 6);
    return el.contains(top);
  });
  expect(hit).toBe(true);
});

/** Events this week in the browser zone: a working day that the week view must show at once. */
function weekEvents() {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const at = (offset: number, h: number, m: number) => {
    const d = new Date(day);
    d.setDate(d.getDate() + offset);
    d.setHours(h, m, 0, 0);
    return d.toISOString();
  };
  const ev = (
    id: string,
    title: string,
    offset: number,
    h: number,
    m: number,
    minutes: number,
  ) => ({
    id,
    title,
    description: null,
    startTime: at(offset, h, m),
    endTime: new Date(new Date(at(offset, h, m)).getTime() + minutes * 60_000).toISOString(),
    location: null,
    meetingLink: null,
    allDay: false,
  });
  return [
    ev("c-1", "Standup", 0, 9, 30, 30),
    ev("c-2", "Lunch with Mina", 0, 12, 0, 60),
    ev("c-3", "Design review", 0, 16, 0, 90),
    ev("c-4", "Interview call", 1, 10, 0, 45),
    ev("c-5", "Dinner", 1, 19, 0, 90),
    ev("c-6", "Office hours", -1, 14, 0, 60),
  ];
}

const calendarApi =
  (extra = mailbox(ROWS).handler) =>
  (call: { path: string; method: string }) => {
    if (call.path === "/api/calendar" && call.method === "GET")
      return { body: { events: weekEvents() } };
    if (call.path === "/api/calendar/calendars") {
      const ref = { account: "primary", calendarId: "primary" };
      const calendar = {
        ref,
        name: "first-user@example.com",
        color: "#0369a1",
        foregroundColor: null,
        primary: true,
        timeZone: null,
        writable: true,
      };
      return {
        body: {
          accounts: [
            {
              account: "primary",
              provider: "google",
              email: "first-user@example.com",
              readOnlyReason: null,
              calendars: [calendar],
            },
          ],
          defaultRef: ref,
        },
      };
    }
    if (call.path === "/api/calendar/next")
      return { body: { now: new Date().toISOString(), timeZone: "UTC", events: [] } };
    if (call.path === "/api/chat/features") {
      return { body: { panelV2: true, steps: true, sources: true, draftEdit: true } };
    }
    if (call.path === "/api/today/needs-you") return { body: { needsYouCount: 0, items: [] } };
    return extra(call as never);
  };

test("the week opens on the working day and fits it on one screen", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signIn(page, { flags: V3, handler: calendarApi() as never, lane: "PUSH" });
  await page.goto("/calendar");
  await expect(page.getByText("Design review").first()).toBeVisible();
  await snap(page, "calendar-week");
  // 09:30 and 19:00 are both inside the visible grid without scrolling.
  for (const title of ["Standup", "Dinner"]) {
    const box = await page.getByText(title).first().boundingBox();
    expect(box && box.y > 0 && box.y + box.height < DESKTOP.height, title).toBe(true);
  }
});

test("the Assistant is a labelled sidebar row", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signIn(page, { flags: V3, handler: calendarApi() as never, lane: "PUSH" });
  await page.goto("/email");
  const row = page.getByTestId("assistant-nav");
  await expect(row).toBeVisible();
  await expect(row).toContainText("Assistant");
  await snap(page, "sidebar-assistant");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("assistant-panel-slot")).toBeVisible();
  await snap(page, "assistant-open");
});

test("a long message in the Assistant composer stays readable", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signIn(page, { flags: V3, handler: calendarApi() as never, lane: "PUSH" });
  await page.goto("/email");
  await page.getByTestId("assistant-nav").click();
  const box = page.getByPlaceholder(/Ask about your mail/i);
  await box.click();
  const lines = Array.from(
    { length: 14 },
    (_, i) => `Line ${i + 1}: please check the mail from the recruiter and draft a reply`,
  );
  await box.fill(lines.join("\n"));
  await snap(page, "assistant-long-message");
  // The composer grows, then scrolls inside itself: the first line can be scrolled back to.
  const state = await box.evaluate((el) => {
    const t = el as HTMLTextAreaElement;
    t.scrollTop = 0;
    const r = t.getBoundingClientRect();
    return {
      height: r.height,
      top: r.top,
      scrollable: t.scrollHeight > t.clientHeight,
      overflowY: getComputedStyle(t).overflowY,
    };
  });
  expect(state.height).toBeGreaterThan(60);
  expect(state.top).toBeGreaterThan(0);
  if (state.scrollable) expect(["auto", "scroll"]).toContain(state.overflowY);
});

/** An open mail beside the list: what the founder's 2026-12-23 check found hard to read. */
function splitApi() {
  const lane = { total: 1951, unread: 1020, threads: 1835 };
  const quiet = { total: 640, unread: 0, threads: 600 };
  const mail = {
    ...ROWS[0],
    threadId: null,
    cc: null,
    body: "The first line of the mail itself.",
    summary: "The sender confirms the visit on Friday.",
    keyPoints: ["Friday at 10:00"],
    renderHtml: null,
    unsubscribe: null,
    attachments: [],
  };
  const context = {
    tier: "PUSH",
    tierReason: "Asks for an answer today",
    linkedInboxAccountId: null,
    firstContact: false,
    repliedCount: null,
    senderLabel: null,
    newerId: null,
    olderId: null,
  };
  return mailbox(ROWS, (call) => {
    if (call.path === "/api/email/lane-counts")
      return {
        body: { counts: { PUSH: lane, MEETING: lane, QUEUE: lane, INFO: quiet, SILENT: quiet } },
      };
    if (call.path === "/api/email/e-1" && call.method === "GET") return { body: mail };
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    if (call.path === "/api/email/e-1/reader-context") return { body: context };
    return undefined;
  }).handler;
}

test("beside an open mail the list shows whole subjects and every lane", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signIn(page, { flags: V3, handler: splitApi(), lane: "PUSH" });
  await page.goto("/email/e-1?markRead=false");
  const row = page.getByTestId("mail-row").first();
  await expect(row).toHaveAttribute("data-row-density", "default");
  const lanes = page.getByTestId("lane-switcher");
  const box = await lanes.boundingBox();
  for (const lane of ["PUSH", "MEETING", "QUEUE", "INFO", "SILENT", "ALL"]) {
    const chip = await lanes.locator(`[data-lane="${lane}"]`).boundingBox();
    expect(chip && box && chip.x + chip.width <= box.x + box.width + 1, lane).toBe(true);
  }
  // The mail starts on the first screen; its reason and summary are each said once.
  const body = page.getByText("The first line of the mail itself.").last();
  await expect(body).toBeInViewport();
  await expect(page.getByText("The sender confirms the visit on Friday.")).toHaveCount(1);
  await expect(page.getByText(/Asks for an answer today/).locator("visible=true")).toHaveCount(1);
  await snap(page, "split-reader");
});

const reader = (page: Page) => page.locator("[data-reader-scroll]");
const widthOf = async (page: Page) => (await reader(page).boundingBox())?.width ?? 0;

/** Room for the mail: what it gets alone, and beside the open Assistant. */
const WIDTHS = [
  { width: 1024, beside: false, list: true, room: 470 },
  { width: 1200, beside: true, list: false, room: 480 },
  { width: 1280, beside: true, list: false, room: 480 },
  { width: 1440, beside: true, list: true, room: 480 },
];

for (const lang of ["en", "ko", "zh"] as const) {
  for (const { width, beside, list, room } of WIDTHS) {
    test(`an open mail stays readable with the Assistant open: ${lang}, ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(page, { flags: V3, handler: splitApi(), lane: "PUSH", lang });
      await page.goto("/email/e-1?markRead=false");
      const body = page.getByText("The first line of the mail itself.").last();
      await expect(body).toBeVisible();
      await expect.poll(() => widthOf(page)).toBeGreaterThanOrEqual(room);
      await expect(page.getByTestId("mail-row").first()).toBeVisible();

      await page.keyboard.press("Control+j");
      await expect(page.getByTestId("assistant-overlay")).toHaveCount(beside ? 0 : 1);
      await expect(page.getByTestId("mail-row").first()).toBeVisible({ visible: list });
      await expect.poll(() => widthOf(page)).toBeGreaterThanOrEqual(room);
      await expect(body).toBeVisible();
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(over).toBeLessThanOrEqual(0);
      await snap(page, `assistant-beside-mail-${lang}-${width}`);

      await page.keyboard.press("Control+j");
      await expect(page.getByTestId("mail-row").first()).toBeVisible();
    });
  }
}

test("the widest Assistant still leaves the mail its room, and gets its width back", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("klorn.split.assistant", "560"));
  await page.setViewportSize({ width: 1200, height: 900 });
  await signIn(page, { flags: V3, handler: splitApi(), lane: "PUSH" });
  await page.goto("/email/e-1?markRead=false");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
  await page.keyboard.press("Control+j");
  await expect(page.getByTestId("mail-row").first()).toBeHidden();
  await expect.poll(() => widthOf(page)).toBeGreaterThanOrEqual(480);
  await page.setViewportSize({ width: 1800, height: 900 });
  await expect(page.getByRole("separator").last()).toHaveAttribute("aria-valuenow", "560");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
});

for (const [lang, name] of [
  ["en", /Mail/],
  ["ko", /메일/],
  ["zh", /邮件/],
] as const) {
  test(`Back brings the folded list back, the Assistant stays open: ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 900 });
    await signIn(page, { flags: V3, handler: splitApi(), lane: "PUSH", lang });
    const row = page.getByTestId("mail-row").first();
    const panel = page.getByRole("separator");
    const back = reader(page).getByRole("link", { name }).first();
    for (const how of ["click", "keyboard"] as const) {
      await page.goto("/email/e-1?markRead=false");
      await expect(row).toBeVisible();
      await page.keyboard.press("Control+j");
      await expect(row).toBeHidden();
      const box = await back.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      if (how === "click") await back.click();
      else {
        await back.focus();
        await page.keyboard.press("Enter");
      }
      await expect(page).toHaveURL(/\/email(\?|$)/);
      await expect(row).toBeVisible();
      await expect(panel).toHaveCount(1);
    }
  });
}

test("opening the Assistant keeps the page as it is, with what was typed", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await signIn(page, { flags: V3, handler: splitApi(), lane: "PUSH" });
  await page.goto("/email/e-1?markRead=false");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
  await page.locator("#main").evaluate((el) => el.setAttribute("data-same", ""));
  const reply = page.getByPlaceholder("Write your reply");
  await reply.fill("Half a sentence");
  await page.keyboard.press("Control+j");
  await expect(page.getByTestId("mail-row").first()).toBeHidden();
  await expect(page.locator("#main[data-same]")).toHaveCount(1);
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(page.getByTestId("assistant-overlay")).toBeVisible();
  await expect(page.locator("#main[data-same]")).toHaveCount(1);
  await expect(reply).toHaveValue("Half a sentence");
});

test("Up next names the day when the event is not today", async ({ page }) => {
  // Wide enough for the calendar's own rail, where Up next lives.
  await page.setViewportSize({ width: 1800, height: 900 });
  const now = new Date();
  const start = new Date(now.getTime() + 5 * 24 * 60 * 60_000);
  // The rail names the day in the browser's zone, which is this machine's.
  const day = new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
  }).format(start);
  const api = calendarApi();
  const event = {
    id: "n-1",
    title: "Coffee chat",
    startTime: start.toISOString(),
    endTime: new Date(start.getTime() + 30 * 60_000).toISOString(),
    location: null,
    joinUrl: null,
    joinProvider: null,
    inProgress: false,
    sourceAccountId: null,
  };
  const handler = (call: { path: string; method: string }) =>
    call.path === "/api/calendar/next"
      ? { body: { now: now.toISOString(), timeZone: "UTC", events: [event] } }
      : api(call);
  await signIn(page, { flags: V3, handler: handler as never, lane: "PUSH" });
  await page.goto("/calendar");
  const next = page.getByRole("button", { name: /Coffee chat/ }).first();
  await expect(next).toContainText(day);
  await snap(page, "up-next");
});

test("the Assistant opens on its newest message", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const api = calendarApi();
  const at = (i: number) => new Date(Date.now() - (60 - i) * 60_000).toISOString();
  const messages = Array.from({ length: 24 }, (_, i) => ({
    id: `m-${i}`,
    role: i % 2 === 0 ? "USER" : "ASSISTANT",
    content: i === 23 ? "The newest answer." : `Message ${i}\n\nA second paragraph.\n\nA third.`,
    metadata: null,
    createdAt: at(i),
  }));
  const handler = (call: { path: string; method: string }) => {
    if (call.path === "/api/chat/conversations" && call.method === "GET")
      return { body: { conversations: [{ id: "c-1", title: "Earlier", updatedAt: at(24) }] } };
    if (call.path === "/api/chat/conversations/c-1/messages") return { body: { messages } };
    return api(call);
  };
  await signIn(page, { flags: V3, handler: handler as never, lane: "PUSH" });
  await page.goto("/email");
  await page.getByTestId("assistant-nav").click();
  const newest = page.getByText("The newest answer.");
  await expect(newest).toBeInViewport();
  // A card that fills in late must not push the end out of view.
  await newest.evaluate((el) => {
    el.insertAdjacentHTML("afterend", '<div data-testid="late" style="height:600px"></div>');
  });
  const gap = () =>
    page.getByTestId("late").evaluate((el) => {
      let box = el.parentElement;
      while (box && box.scrollHeight <= box.clientHeight + 1) box = box.parentElement;
      return box ? box.scrollHeight - box.scrollTop - box.clientHeight : -1;
    });
  await expect.poll(gap).toBeLessThan(4);
  await snap(page, "assistant-newest");
});

test("an expired clean-up card can be asked for again", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const api = calendarApi();
  const asked: unknown[] = [];
  const old = new Date(Date.now() - 3 * 3_600_000).toISOString();
  const expired = {
    type: "plan",
    planId: "11111111-1111-4111-8111-111111111111",
    idsHash: "a".repeat(64),
    expiresAt: new Date(Date.now() - 3_600_000).toISOString(),
    kind: "trash",
    count: 24,
    accounts: ["first-user@example.com"],
    topSenders: [],
    sample: [],
    undoable: true,
  };
  const messages = [
    { id: "m-1", role: "USER", content: "Clean up the newsletters", metadata: null },
    {
      id: "m-2",
      role: "ASSISTANT",
      content: "Review this clean-up.",
      metadata: { mailActionDraft: expired },
    },
  ].map((m) => ({ ...m, createdAt: old }));
  const handler = (call: { path: string; method: string; body?: unknown }) => {
    if (call.path === "/api/chat/conversations" && call.method === "GET")
      return { body: { conversations: [{ id: "c-1", title: "Earlier", updatedAt: old }] } };
    if (call.path === "/api/chat/conversations/c-1/messages") {
      if (call.method === "GET") return { body: { messages } };
      asked.push(call.body);
      return { body: { reply: "Here is a new card.", eventDraft: null } };
    }
    return api(call);
  };
  await signIn(page, { flags: V3, handler: handler as never, lane: "PUSH" });
  await page.goto("/email");
  // One row per conversation, so the total says conversations.
  await expect(page.getByText(/\d+ conversations?/).first()).toBeVisible();
  await page.getByTestId("assistant-nav").click();
  await expect(page.getByText("This card expired. Ask again to clean up.")).toBeVisible();
  await snap(page, "assistant-expired-card");
  await page.getByRole("button", { name: "Ask again" }).click();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toMatchObject({ text: "Clean up the newsletters" });
});
