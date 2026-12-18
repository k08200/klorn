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
