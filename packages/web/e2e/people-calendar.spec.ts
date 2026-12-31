import type { Locator, Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  type Flags,
  type Handler,
  horizontalOverflow,
  type Lang,
  shot,
  signedInUser,
  signIn,
  type Theme,
  test,
} from "./support/mail-cleanup";

/**
 * The calendar under PEOPLE_HOME (founder design v10, picture 5): seven days
 * from today over the whole sheet, flat events, and the deadlines read from
 * mail between them. Every API call is mocked, with made-up events and mail.
 */

const PEOPLE = {
  ...FLAGS_ON,
  shellV3: true,
  mailV3: true,
  peopleHome: true,
  dueDigest: true,
  calendarV2: true,
} as unknown as Flags;

/** Wednesday 23 December 2026, 11:20 in the test browser's zone. */
const NOW = new Date(2026, 11, 23, 11, 20);
/** What was due today at six is past: then an early one of another day comes first. */
const EVENING = new Date(2026, 11, 23, 19);
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, 23 + day, hour, minute).toISOString();

const event = (id: string, title: string, day: number, from: number, to: number) => ({
  id,
  title,
  description: null,
  location: null,
  startTime: at(day, from),
  endTime: at(day, Math.floor(to), (to % 1) * 60),
  allDay: false,
  color: null,
  readOnly: false,
});
const EVENTS = [
  event("v-1", "디자인 리뷰", 0, 10, 11),
  event("v-2", "투자자 미팅", 0, 14, 15),
  event("v-3", "주간 계획", 0, 17, 17.75),
  event("v-4", "고객 통화", 1, 11, 12),
  event("v-5", "팀 회의", 5, 10, 11),
  {
    ...event("v-6", "성탄절", 2, 0, 0),
    startTime: "2026-12-25T00:00:00.000Z",
    endTime: "2026-12-26T00:00:00.000Z",
    allDay: true,
    readOnly: true,
  },
];

/** One more deadline from mail, for the test that says so. */
let early: string | null = null;

/** Free on Monday at two; on Thursday beside the call. */
const OFFERS = [at(1, 11), at(5, 14)];
let offers = OFFERS;

/** What the calendar holds; each test opens with these unless it says others. */
let shown = EVENTS;

const need = (id: string, name: string, title: string, dueAt: string) => ({
  id: `replyDeadline:${id}`,
  kind: "replyDeadline",
  sourceId: id,
  title,
  why: "",
  from: `${name} <${id}@mail.example>`,
  tier: "PUSH",
  inboxAccountId: null,
  inboxLabel: null,
  primaryAction: "reply",
  href: `/email/${id}`,
  at: dueAt,
  overdue: false,
});

const handler: Handler = (call) => {
  const fixed: Record<string, unknown> = {
    "/api/auth/me": { user: { ...signedInUser(PEOPLE), calendarV2: true, entitled: true } },
    "/api/calendar": { events: shown },
    "/api/calendar/calendars": { accounts: [], defaultRef: null },
    "/api/calendar/next": { now: NOW.toISOString(), timeZone: "UTC", events: [] },
    "/api/today/needs-you": {
      needsYouCount: 2,
      items: [
        need("e-1", "박서연", "계약서 수정본, 오늘 확인 가능할까요?", at(0, 18)),
        need("e-2", "정하늘", "면접 가능 시간 회신 요청", at(1, 23, 59)),
        ...(early ? [need("e-6", "한지우", "출고 시간 확인", early)] : []),
        {
          ...need("e-5", "이준호", "커피챗 제안드립니다", at(0, 9)),
          id: "pushMail:e-5",
          kind: "pushMail",
          offeredTimes: offers,
        },
      ],
      incomplete: [],
      generatedAt: NOW.toISOString(),
    },
    "/api/commitments/due-soon": {
      items: [
        {
          id: "c-1",
          title: "챌린지 접수",
          dueAt: at(6, 23, 59),
          dueText: "",
          dueBucket: "thisWeek",
          dueDays: 6,
          evidence: null,
          origin: "mail",
          counterpartyName: null,
          counterpartyEmail: null,
          emailId: "e-4",
          subject: null,
          linkedInboxAccountId: null,
        },
      ],
    },
    "/api/email/waiting-on": { minDays: 2, items: [] },
    "/api/email/accounts/health": { accounts: [] },
    "/api/notifications": { notifications: [], unread: 0 },
  };
  if (call.method === "GET" && call.path in fixed) return { body: fixed[call.path] };
  return undefined;
};

async function open(
  page: Page,
  options: {
    lang?: Lang;
    theme?: Theme;
    width?: number;
    height?: number;
    now?: Date;
    events?: typeof EVENTS;
    early?: string;
    offers?: string[];
  } = {},
) {
  const { lang = "ko", theme = "light", width = 1600, height = 900 } = options;
  shown = options.events ?? EVENTS;
  early = options.early ?? null;
  offers = options.offers ?? OFFERS;
  await page.clock.setFixedTime(options.now ?? NOW);
  await page.setViewportSize({ width, height });
  await signIn(page, { flags: PEOPLE, lang, theme, handler });
  await page.goto("/calendar");
  await expect(page.locator(".ph-cal")).toBeVisible();
}
const due = (page: Page) => page.getByTestId("calendar-deadline");

for (const [name, options] of [
  ["ko-1280", {}],
  ["en-1280-dark", { lang: "en", theme: "dark" }],
] as const) {
  test(`the times a mail offers stand as outlines, ${name}`, async ({ page }) => {
    await open(page, { width: 1280, height: 800, ...options });
    const offers = page.getByTestId("calendar-offer");
    await expect(offers).toHaveCount(2);
    // They are not deadlines, and not events.
    await expect(due(page)).toHaveCount(3);
    const free = offers.last();
    await expect(free).toContainText("커피챗?");
    await expect(free).toHaveAttribute("aria-label", /이준호/);
    await expect(free).toHaveAttribute("href", /^\/email\/e-5\?/);
    // Beside the call at that hour, whose name stays readable.
    const callBlock = page.locator(".ph-cal-event", { hasText: "고객 통화" });
    const call = await callBlock.boundingBox();
    const words = await callBlock.getByText("고객 통화").boundingBox();
    const beside = await offers.first().boundingBox();
    const alone = await free.boundingBox();
    if (!call || !words || !beside || !alone) throw new Error("not drawn");
    expect(beside.x - call.x).toBeGreaterThan(call.width * 0.45);
    expect(alone.width).toBeGreaterThan(beside.width);
    // Its words end before the outline; the time is in its name, not cut in half.
    expect(words.x + words.width).toBeLessThanOrEqual(beside.x);
    await expect(callBlock).not.toContainText("11:00");
    await expect(callBlock).toHaveAttribute("aria-label", /11:00/);
    await free.scrollIntoViewIfNeeded();
    await shot(page, `people-calendar-offer-${name}`);
  });
}

test("seven days from today, with the deadlines read from mail", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("heading", { level: 2, name: "12월 23일부터 29일" })).toBeVisible();
  await expect(page.locator(".ph-cal-day")).toHaveCount(7);
  await expect(page.locator(".ph-cal-day").first()).toHaveAttribute("aria-current", "date");
  await expect(page.locator(".ph-cal-hour", { hasText: "낮 12" })).toBeVisible();

  const event = (title: string) => page.locator(".ph-cal-event", { hasText: title });
  await expect(event("디자인 리뷰")).toHaveAttribute("data-past", "true");
  await expect(event("투자자 미팅")).not.toHaveAttribute("data-past", "true");

  await expect(due(page)).toHaveCount(3);
  const contract = due(page).filter({ hasText: "박서연님께 답장 오후 6시" });
  await expect(contract).toHaveAttribute("data-urgent", "true");
  await expect(contract).toBeInViewport();
  await expect(due(page).filter({ hasText: "정하늘님께 답장" })).not.toHaveAttribute(
    "data-urgent",
    "true",
  );
  await expect(contract).toHaveAttribute("href", /^\/email\/e-1\?/);
  await shot(page, "people-calendar-ko-1600");
});

/** Where a mark stands: whole, below the days, above the notice. */
const placeOf = (mark: Locator) =>
  mark.evaluate((el) => {
    const words = el.querySelector("span") as HTMLElement;
    const box = words.getBoundingClientRect();
    const grid = el.closest(".ph-cal-grid") as HTMLElement;
    const head = grid.firstElementChild as HTMLElement;
    const notice = document.querySelector("#klorn-notices > *");
    const card = notice?.getBoundingClientRect();
    const on = document.elementFromPoint(box.left + 20, box.top + box.height / 2);
    return {
      underDays: box.top >= head.getBoundingClientRect().bottom,
      inGrid: box.bottom <= Math.min(grid.getBoundingClientRect().bottom, innerHeight),
      overNotice: !card || card.height === 0 || box.bottom <= card.top,
      onTop: on === words || words.contains(on),
    };
  });
const IN_SIGHT = { underDays: true, inGrid: true, overNotice: true, onTop: true };

for (const [width, height] of [
  [1440, 900],
  [1366, 650],
  [1366, 520],
] as const) {
  for (const asks of [false, true]) {
    test(`today's deadline is in sight, ${width}x${height}, ${asks ? "with" : "without"} a notice`, async ({
      page,
    }) => {
      // The card that offers notifications stands while they are not decided on.
      await page.addInitScript(
        (permission) => {
          Object.defineProperty(Notification, "permission", { get: () => permission });
        },
        asks ? "default" : "denied",
      );
      await open(page, { width, height });
      const mark = due(page).filter({ hasText: "박서연님께 답장" });
      await expect(mark).toBeVisible();
      const card = page.locator("#klorn-notices > *");
      // It comes a little later than the calendar. A low window has no room for it.
      if (asks) await expect(card.first()).toBeAttached();
      if (asks && height >= 700) await expect(card.first()).toBeVisible();
      else await expect(card.filter({ visible: true })).toHaveCount(0);
      await expect.poll(() => placeOf(mark)).toEqual(IN_SIGHT);
      await shot(page, `people-calendar-today-${height}-${asks ? "notice" : "plain"}`);
    });
  }
}

test("today's open deadline comes before an early one of another day", async ({ page }) => {
  await open(page, { width: 1200, height: 520, early: at(1, 8, 5) });
  await expect(due(page)).toHaveCount(4);
  const mark = due(page).filter({ hasText: "박서연님께 답장" });
  await expect.poll(() => placeOf(mark)).toEqual(IN_SIGHT);
});

for (const [name, from, to] of [
  ["the keyboard opens", [1200, 900], [1200, 520]],
  // A phone held upright shows a list of days, without this grid.
  ["a tablet is turned", [1024, 768], [768, 1024]],
] as const) {
  test(`who has scrolled is not thrown back when ${name}`, async ({ page }) => {
    await open(page, { width: from[0], height: from[1] });
    await expect(due(page).first()).toBeAttached();
    const grid = page.locator(".ph-cal-grid");
    await page.waitForLoadState("networkidle");
    await grid.evaluate((el) => {
      el.scrollTop = 150;
    });
    for (const [width, height] of [to, from]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(400);
      expect(await grid.evaluate((el) => el.scrollTop)).toBe(150);
    }
  });
}

for (const height of [900, 520]) {
  test(`a deadline before nine opens in sight, not under the header, ${height}`, async ({
    page,
  }) => {
    await open(page, { width: 1200, height, early: at(1, 8, 5), now: EVENING });
    const mark = due(page).filter({ hasText: "한지우님께 답장" });
    await expect(mark).toBeVisible();
    // What lies on top at the middle of its words is the mark itself.
    await expect
      .poll(() =>
        mark.locator("span").evaluate((words) => {
          const box = words.getBoundingClientRect();
          const top = document.elementFromPoint(box.left + 20, box.top + box.height / 2);
          return top === words || words.contains(top);
        }),
      )
      .toBe(true);
    // A grid the user has scrolled stays where they put it.
    const grid = page.locator(".ph-cal-grid");
    const put = await grid.evaluate((el) => {
      el.scrollTop += 40;
      return el.scrollTop;
    });
    await page.getByRole("button", { name: "다음 기간" }).click();
    await page.getByRole("button", { name: "이전 기간" }).click();
    await expect(mark).toBeAttached();
    expect(await grid.evaluate((el) => el.scrollTop)).toBe(put);
  });
}

test("a deadline just after midnight opens in sight", async ({ page }) => {
  await open(page, { width: 1200, height: 800, early: at(1, 0, 20), now: EVENING });
  const mark = due(page).filter({ hasText: "한지우님께 답장" });
  await expect
    .poll(() =>
      mark.locator("span").evaluate((words) => {
        const box = words.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + 20, box.top + box.height / 2);
        return top === words || words.contains(top);
      }),
    )
    .toBe(true);
});

test("the Now line is right again as soon as the page is seen", async ({ page }) => {
  const line = page.locator(".ph-cal-now");
  const top = () => line.evaluate((el) => Number.parseFloat((el as HTMLElement).style.top));
  await open(page, { events: [], now: new Date(2027, 1, 10, 11, 0) });
  const before = await top();
  // The computer slept for two hours; its timers did not run.
  await page.clock.setFixedTime(new Date(2027, 1, 10, 13, 0));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(async () => Math.round(((await top()) / before) * 11)).toBe(13);
});

test("a week with nothing in it opens at nine, and going on does not jump", async ({ page }) => {
  await open(page, { width: 1200, height: 520, events: [], now: new Date(2027, 1, 10, 11, 20) });
  const grid = page.locator(".ph-cal-grid");
  const top = () => grid.evaluate((el) => el.scrollTop);
  // Nine o'clock is 432 px down; a little room above it stays in sight.
  await expect.poll(top).toBeGreaterThan(380);
  expect(await top()).toBeLessThanOrEqual(432);
  await grid.evaluate((el) => {
    el.scrollTop = 650;
  });
  const put = await top();
  await page.getByRole("button", { name: "다음 기간" }).click();
  await page.waitForTimeout(300);
  expect(await top()).toBe(put);
});

test("two offers at one hour stand side by side, also beside an event", async ({ page }) => {
  await open(page, {
    width: 1600,
    height: 800,
    // The second begins inside the first and ends after the call, or touches no event.
    offers: [at(1, 11, 15), at(1, 12), at(5, 14), at(5, 14, 30)],
  });
  const offers = page.getByTestId("calendar-offer");
  await expect(offers).toHaveCount(4);
  const boxes = await offers.evaluateAll((marks) =>
    marks
      .map((mark) => mark.getBoundingClientRect())
      .map(({ left, right }) => ({ left, right }))
      .sort((a, b) => a.left - b.left),
  );
  // By place: the two beside the call, then the two of the free hour.
  for (const [first, second] of [boxes.slice(0, 2), boxes.slice(2)]) {
    expect(first.right).toBeLessThanOrEqual(second.left);
  }
  const call = await page.locator(".ph-cal-event", { hasText: "고객 통화" }).boundingBox();
  if (!call) throw new Error("not drawn");
  expect(boxes[0].left).toBeGreaterThan(call.x + call.width * 0.45);
  await shot(page, "people-calendar-offers-two");
});

test("an offered time before nine opens in sight", async ({ page }) => {
  await open(page, { width: 1200, height: 520, offers: [at(1, 7)], now: EVENING });
  const offer = page.getByTestId("calendar-offer");
  await expect(offer).toHaveCount(1);
  await expect
    .poll(() =>
      offer.evaluate((mark) => {
        const box = mark.getBoundingClientRect();
        return mark.contains(document.elementFromPoint(box.left + 20, box.top + 12));
      }),
    )
    .toBe(true);
});

/** The last thing of a page can be scrolled clear of the bottom bar. */
for (const path of ["/calendar", "/settings"]) {
  test(`on the smallest window nothing ends under the bottom bar, ${path}`, async ({ page }) => {
    await open(page, { width: 466, height: 513 });
    // Leaving a page half loaded cuts its requests, which Firefox reports as errors.
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);
    await page.goto(path);
    // Settings has no page of its own: it moves on to its first section.
    if (path === "/settings") await page.waitForURL(/\/settings\/\w+/);
    const nav = page.getByRole("navigation").filter({ hasText: "어시스턴트" }).last();
    await expect(nav).toBeVisible();
    await page.waitForLoadState("networkidle");
    const readGap = () =>
      page.evaluate(() => {
        for (const el of document.querySelectorAll("*")) {
          const flow = getComputedStyle(el).overflowY;
          if (/auto|scroll/.test(flow)) el.scrollTop = el.scrollHeight;
        }
        window.scrollTo(0, document.body.scrollHeight);
        const bar = [...document.querySelectorAll("nav")].filter(
          (n) => n.textContent?.includes("어시스턴트") && n.getBoundingClientRect().height > 0,
        );
        // The settings' own list of sections has that word too; the bar is the lowest.
        const top = Math.max(...bar.map((n) => n.getBoundingClientRect().top));
        const ends = [...document.querySelectorAll("#main a, #main button, #main input")]
          .filter((e) => !bar.some((n) => n.contains(e)))
          .map((e) => e.getBoundingClientRect())
          .filter((r) => r.height > 2 && r.top < innerHeight)
          .map((r) => r.bottom);
        return ends.length === 0 ? null : top - Math.max(...ends);
      });
    // Settings draws its rows a moment after the network is quiet.
    await expect.poll(readGap).not.toBeNull();
    expect((await readGap()) as number).toBeGreaterThanOrEqual(0);
  });
}

test("a week on and back; Today returns", async ({ page }) => {
  await open(page);
  const title = page.locator(".ph-cal-title");
  await page.getByRole("button", { name: "다음 기간" }).click();
  await expect(title).toHaveText("12월 30일부터 1월 5일");
  await page.getByRole("button", { name: "이전 기간" }).click();
  await expect(title).toHaveText("12월 23일부터 29일");
  await page.getByRole("button", { name: "다음 기간" }).click();
  await page.getByRole("button", { name: "오늘", exact: true }).click();
  await expect(title).toHaveText("12월 23일부터 29일");
});

test("the calendars and the bar open on a click, and C goes to the bar", async ({ page }) => {
  await open(page);
  const bar = page.locator("#calendar-nl-bar");
  await expect(bar).toHaveCount(0);
  await page.getByRole("button", { name: "캘린더", exact: true }).click();
  await expect(bar).toBeVisible();
  await expect(page.getByRole("navigation", { name: "캘린더" })).toBeVisible();
  await shot(page, "people-calendar-tools");
  await page.getByRole("button", { name: "캘린더", exact: true }).click();
  await expect(bar).toHaveCount(0);
  await page.keyboard.press("c");
  await expect(bar).toBeFocused();
});

test("an event opens beside the week", async ({ page }) => {
  await open(page);
  await page.locator(".ph-cal-event", { hasText: "투자자 미팅" }).click();
  await expect(page.getByRole("button", { name: "일정 상세 닫기" })).toBeVisible();
  await expect(page.locator(".ph-cal-day")).toHaveCount(7);
  await shot(page, "people-calendar-peek");
});

for (const [name, options] of [
  ["1000-en", { width: 1000, height: 750, lang: "en" }],
  ["700-dark", { width: 700, height: 800, theme: "dark" }],
  ["390", { width: 390, height: 844 }],
  ["1366", { width: 1366, height: 768 }],
] as const) {
  test(`fits ${name}`, async ({ page }) => {
    await open(page, options);
    await expect(page.locator(".ph-cal-title")).toBeVisible();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    await shot(page, `people-calendar-${name}`);
  });
}

test("a phone's schedule has the deadlines, and New event on the title's row", async ({ page }) => {
  await open(page, { width: 390, height: 844 });
  await expect(due(page)).toHaveCount(3);
  const contract = due(page).filter({ hasText: "박서연님께 답장 오후 6시" });
  await expect(contract).toHaveAttribute("data-urgent", "true");
  await expect(contract).toHaveAttribute("href", /^\/email\/e-1\?markRead=false/);
  // Between the day's events, at its time: after the 5 PM one.
  const today = page.getByRole("region", { name: /12월 23일/ }).getByRole("listitem");
  await expect(today).toHaveText([/디자인 리뷰/, /투자자 미팅/, /주간 계획/, /박서연님께 답장/]);
  const title = await page.locator(".ph-cal-title").boundingBox();
  const add = await page.getByRole("button", { name: "새 일정" }).boundingBox();
  if (!title || !add) throw new Error("not drawn");
  expect(Math.abs(title.y + title.height / 2 - (add.y + add.height / 2))).toBeLessThan(6);
  // "Calendars" shares the views' row.
  const views = await page.getByRole("radiogroup").boundingBox();
  const calendars = await page.getByRole("button", { name: "캘린더", exact: true }).boundingBox();
  if (!views || !calendars) throw new Error("not drawn");
  expect(calendars.y).toBeLessThan(views.y + views.height);
});

test("a phone's schedule names who offers the time", async ({ page }) => {
  await open(page, { width: 390, height: 844 });
  const offer = page.getByRole("link", { name: /이준호님이 제안한 시간/ });
  await expect(offer).toHaveCount(2);
  await offer.last().scrollIntoViewIfNeeded();
  await shot(page, "people-calendar-offer-390");
});

test("the month lies on the sheet", async ({ page }) => {
  await open(page, { theme: "dark" });
  await page.getByRole("radio", { name: "월", exact: true }).click();
  await expect(page.locator(".ph-cal-title")).toContainText("12월");
  await shot(page, "people-calendar-month-dark");
});

for (const lang of ["ko", "en"] as const) {
  for (const width of [390, 480]) {
    test(`a long title and "overlap" cover nothing at ${width}, ${lang}`, async ({ page }) => {
      // 28 December to 3 January, with two events at one time.
      await open(page, {
        width,
        height: 844,
        lang,
        now: new Date(2026, 11, 28, 11, 20),
        events: [...EVENTS, event("v-7", "면접", 5, 10, 11.5)],
      });
      const title = page.locator(".ph-cal-title");
      await expect(title.locator("span")).toBeVisible();
      const covered = await page.evaluate(() => {
        const words = document.createRange();
        words.selectNodeContents(document.querySelector(".ph-cal-title") as Element);
        const lines = [...words.getClientRects()];
        return [...document.querySelectorAll(".ph-cal-head button")]
          .filter((button) => {
            const b = button.getBoundingClientRect();
            return lines.some(
              (r) =>
                r.left < b.right - 1 &&
                r.right > b.left + 1 &&
                r.top < b.bottom - 1 &&
                r.bottom > b.top + 1,
            );
          })
          .map((button) => button.textContent);
      });
      expect(covered).toEqual([]);
      // Two lines at most, New event beside them, and the views on the row below.
      const [dates, add, views] = await Promise.all([
        title.evaluate((h) => {
          const text = document.createRange();
          text.selectNode(h.firstChild as Node);
          return text.getBoundingClientRect().height;
        }),
        page.getByRole("button", { name: /^(새 일정|New event)$/ }).boundingBox(),
        page.getByRole("radiogroup").boundingBox(),
      ]);
      if (!add || !views) throw new Error("not drawn");
      expect(dates).toBeLessThan(50);
      expect(views.y).toBeGreaterThanOrEqual(add.y + add.height - 1);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
      await shot(page, `people-calendar-title-${width}-${lang}`);
    });
  }
}

/** The card that offers notifications: it stands over the page and asks nothing now. */
const PUSH_OFFER = "푸시 알림 켜기";

test.describe("a file of the calendar is missing for a moment", () => {
  // The worker would fetch the file itself, past the made-up 404.
  test.use({ serviceWorkers: "block" });
  for (const asked of [false, true]) {
    const name = asked ? ", also beside the offer of notifications" : "";
    test(`coming from Home, it loads itself once more and is whole${name}`, async ({
      page,
      consoleGuard,
    }) => {
      // The missing file is this test's own doing. Firefox names the error only "Error".
      consoleGuard.allow(/404 \(Not Found\)|ChunkLoadError|^Error$/);
      if (asked) {
        // Nobody has said yes or no yet, as in most browsers; a test browser says no.
        await page.addInitScript(() =>
          Object.defineProperty(Notification, "permission", { get: () => "default" }),
        );
      }
      await page.clock.setFixedTime(NOW);
      await page.setViewportSize({ width: 1280, height: 800 });
      await signIn(page, { flags: PEOPLE, lang: "ko", theme: "light", handler });
      let missing = true;
      let lost = 0;
      let opened = 0;
      page.on("request", (request) => {
        if (request.isNavigationRequest()) opened += 1;
      });
      await page.route(/\/_next\/static\/chunks\/app\/calendar\/page-[^/]+\.js$/, (route) => {
        if (!missing) return route.continue();
        lost += 1;
        return route.fulfill({ status: 404, contentType: "text/html", body: "<p>Not found</p>" });
      });
      await page.goto("/today");
      await page.locator(".ph-nav").getByRole("link", { name: "캘린더" }).click();
      await expect.poll(() => lost).toBeGreaterThan(0);
      if (asked) await expect(page.getByLabel(PUSH_OFFER)).toBeVisible();
      await page.waitForTimeout(700);
      await shot(page, "missing-files-calendar-before");
      missing = false;
      await expect.poll(() => opened, { timeout: 10_000 }).toBe(2);
      await expect(page).toHaveURL(/\/calendar/);
      await expect(page.locator(".ph-cal")).toBeVisible();
      await expect(page.locator(".ph-cal-event", { hasText: "고객 통화" })).toBeVisible();
      await expect(page.locator("#klorn-missing-files")).toHaveCount(0);
      await page.waitForTimeout(3_500);
      expect(opened).toBe(2);
      await shot(page, "missing-files-calendar-after");
    });
  }
});
