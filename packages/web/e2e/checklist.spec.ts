import type { ChecklistItem, ChecklistSuggestion } from "@klorn/contract";
import type { Locator, Page } from "@playwright/test";
import {
  expect,
  expectTargets,
  FLAGS_ON,
  type Handler,
  horizontalOverflow,
  type Lang,
  listMail,
  lowestContrast,
  mailbox,
  PHONE,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The checklist (CHECKLIST_ENABLED): its page, its lines on Home, and "Add to
 * checklist" on a mail. Every API call is mocked, with made-up data.
 * CHECKLIST_SHOTS=<dir> writes the pictures.
 */

const SHOTS = process.env.CHECKLIST_SHOTS;
const DESKTOP = { width: 1280, height: 900 };
const ZONE = "Asia/Seoul";
test.use({ timezoneId: ZONE });

const day = (days: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(
    new Date(Date.now() + days * 86_400_000),
  );
const at = (days: number, time: string) => new Date(`${day(days)}T${time}:00+09:00`).toISOString();

const item = (id: string, title: string, over: Partial<ChecklistItem> = {}): ChecklistItem => ({
  id,
  title,
  state: "todo",
  area: "work",
  due: null,
  overdue: false,
  dueToday: false,
  remindAt: null,
  quietUntil: null,
  doneAt: null,
  doneToday: false,
  mail: null,
  promise: null,
  askDone: false,
  ...over,
});

const WORDS = {
  en: {
    quote: "Send the revised quote for the spring order",
    report: "Write the December sales report",
    room: "Book a room for the team meeting",
    dentist: "Dentist",
    call: "Call the bank about the card",
    visa: "Renew the visa papers",
    old: "Order name cards",
    mail: "Quote for the spring order",
    from: "Dana Park",
    found: "Share the contract draft with the legal team",
    evidence: "I will share the draft with legal by {day}.",
  },
  ko: {
    quote: "봄 주문 수정 견적서 보내기",
    report: "12월 매출 보고서 쓰기",
    room: "팀 회의실 예약하기",
    dentist: "치과",
    call: "카드 문제로 은행에 전화하기",
    visa: "비자 서류 갱신하기",
    old: "명함 주문하기",
    mail: "봄 주문 견적 요청드립니다",
    from: "박다나",
    found: "계약서 초안을 법무팀에 공유하기",
    evidence: "{day}까지 초안을 법무팀에 공유하겠습니다.",
  },
  zh: {
    quote: "发送春季订单的修改报价",
    report: "写十二月销售报告",
    room: "预订团队会议室",
    dentist: "看牙医",
    call: "为银行卡的事给银行打电话",
    visa: "更新签证材料",
    old: "订购名片",
    mail: "春季订单报价",
    from: "朴丹娜",
    found: "把合同草稿发给法务",
    evidence: "我会在{day}前把草稿发给法务。",
  },
} satisfies Record<Lang, Record<string, string>>;

function sample(lang: Lang): { items: ChecklistItem[]; suggestions: ChecklistSuggestion[] } {
  const w = WORDS[lang];
  return {
    items: [
      item("quote", w.quote, {
        due: { date: day(-1), time: "17:00" },
        overdue: true,
        mail: { id: "e1", subject: w.mail, from: `${w.from} <dana@example.com>` },
        promise: { to: w.from },
        askDone: true,
      }),
      item("report", w.report, { state: "doing" }),
      item("call", w.call, {
        area: "personal",
        due: { date: day(0), time: "23:30" },
        dueToday: true,
        remindAt: at(0, "23:30"),
        quietUntil: "08:00",
      }),
      item("dentist", w.dentist, {
        area: "personal",
        due: { date: day(0), time: null },
        dueToday: true,
      }),
      item("room", w.room, { due: { date: day(1), time: "10:00" }, remindAt: at(1, "10:00") }),
      item("visa", w.visa, { area: "personal", due: { date: day(9), time: null } }),
      item("old", w.old, { state: "done", doneAt: at(0, "00:01"), doneToday: true }),
      item("older", `${w.old} 2`, { state: "done", doneAt: at(-3, "09:00") }),
    ],
    suggestions: [
      {
        id: "c1",
        title: w.found,
        due: { date: day(3), time: null },
        // The weekday the row's own date falls on.
        evidence: w.evidence.replace(
          "{day}",
          new Intl.DateTimeFormat(lang, { weekday: "long", timeZone: "UTC" }).format(
            new Date(`${day(3)}T12:00:00Z`),
          ),
        ),
        from: w.from,
        mailId: "e1",
      },
    ],
  };
}

interface State extends ReturnType<typeof sample> {
  open: boolean;
  /** Mail that waits on Home. */
  waiting: boolean;
  fail: boolean;
  liquid: boolean;
  /** Which Home: people first, the redesigned Today, or the first one. */
  home: "people" | "v3" | "v2";
}
const server = (lang: Lang = "en", over: Partial<State> = {}): State => ({
  ...sample(lang),
  open: true,
  waiting: false,
  fail: false,
  liquid: true,
  home: "people",
  ...over,
});

const MAIL = {
  ...listMail("e1", "Quote for the spring order", { tier: "PUSH" }),
  from: "Dana Park <dana@example.com>",
  senderEmail: "dana@example.com",
  threadId: null,
  body: "Could you send the quote?",
  attachments: [],
};

function handler(state: State): Handler {
  const box = mailbox([MAIL]);
  return (call) => {
    if (call.path === "/api/auth/me") {
      const flags = {
        shellV3: state.home !== "v2",
        peopleHome: state.home === "people",
        unifiedHome: true,
        entitled: true,
        liquidGlass: state.liquid,
        checklist: state.open,
        timezone: ZONE,
      };
      return { body: { user: { ...signedInUser(FLAGS_ON), ...flags } } };
    }
    if (call.path.startsWith("/api/checklist") && state.fail && call.method !== "GET") {
      return { status: 503, body: { error: "Down" } };
    }
    if (call.path === "/api/checklist" && call.method === "GET") {
      const { items, suggestions } = state;
      return { body: { items, suggestions, timeZone: ZONE, today: day(0) } };
    }
    if (call.path === "/api/checklist") {
      const input = call.body as Partial<ChecklistItem> & { title: string };
      const added = item(`n${state.items.length}`, input.title, {
        due: input.due ?? null,
        area: input.area ?? "work",
        dueToday: input.due?.date === day(0),
        remindAt: input.due?.time ? `${input.due.date}T${input.due.time}:00+09:00` : null,
      });
      state.items = [added, ...state.items];
      return { body: { item: added } };
    }
    if (call.path === "/api/checklist/from-mail") {
      return { body: { item: item("m", "Quote"), created: true } };
    }
    const one = /^\/api\/checklist\/([^/]+)(\/later)?$/.exec(call.path);
    if (one) {
      const was = state.items.find((row) => row.id === one[1]);
      if (!was) return { status: 404, body: { error: "Not found" } };
      if (call.method === "DELETE") {
        state.items = state.items.filter((row) => row !== was);
        return { status: 200, body: {} };
      }
      const { notYet, ...patch } = one[2]
        ? { remindAt: at(1, "09:00"), quietUntil: null, notYet: undefined }
        : (call.body as Partial<ChecklistItem> & { notYet?: boolean });
      const next: ChecklistItem = { ...was, ...patch, askDone: notYet ? false : was.askDone };
      next.doneToday = next.state === "done";
      state.items = state.items.map((row) => (row === was ? next : row));
      return { body: { item: next } };
    }
    if (call.path === "/api/commitments/c1") {
      state.suggestions = [];
      return { body: { commitment: {} } };
    }
    if (call.path === "/api/today/needs-you") {
      const waits = {
        id: "pushMail:e1",
        kind: "pushMail",
        sourceId: "e1",
        title: "Quote for the spring order",
        why: "Asked you a question",
        from: MAIL.from,
        tier: "PUSH",
        inboxAccountId: null,
        inboxLabel: null,
        primaryAction: "reply",
        href: "/email/e1",
        at: new Date().toISOString(),
        overdue: false,
      };
      const items = state.waiting ? [waits] : [];
      return { body: { items, needsYouCount: items.length, incomplete: [], generatedAt: "" } };
    }
    if (call.path === "/api/email/e1") return { body: MAIL };
    if (call.path === "/api/email/e1/caution") return { body: { emailId: "e1", caution: null } };
    if (call.path === "/api/email/waiting-on") return { body: { minDays: 2, items: [] } };
    if (call.path === "/api/commitments/due-soon") return { body: { items: [] } };
    if (call.path === "/api/briefing/status") {
      const automation = { enabled: false, briefingTime: null };
      return { body: { today: null, automation, delivery: null } };
    }
    if (call.path === "/api/calendar") return { body: { events: [] } };
    return box.handler(call);
  };
}

/** What is painted past the side of `root`, and lines of a row that lie over each other. */
const misplaced = (root: Locator) =>
  root.evaluate((root) => {
    const shown = [...root.querySelectorAll<HTMLElement>("*")].filter(
      (el) => !el.closest(".sr-only") && el.getClientRects().length > 0,
    );
    const side = root.getBoundingClientRect();
    const out = shown
      .filter((el) => el.getBoundingClientRect().right > side.right + 1)
      .map((el) => `past the side: ${el.tagName} ${el.className}`);
    const words = (el: Element) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect();
    };
    for (const row of root.querySelectorAll(".ck-row")) {
      const title = row.querySelector(".ck-title");
      const meta = row.querySelector(".ck-meta");
      // The line boxes may touch by a pixel or two; the letters may not.
      if (title && meta?.textContent && words(title).bottom > words(meta).top + 3) {
        out.push(`over each other: ${title.textContent}`);
      }
    }
    return out;
  });

/** The dev server's own badge. */
const hideBadge = (page: Page) => page.addStyleTag({ content: "nextjs-portal { display: none }" });

const NAME: Record<Lang, string> = { en: "Checklist", ko: "체크리스트", zh: "清单" };
const HEADS: Record<Lang, string[]> = {
  en: ["Doing", "To do", "Found in your mail"],
  ko: ["하는 중", "해야 할 일", "메일에서 찾은 일"],
  zh: ["进行中", "待办", "在邮件中找到"],
};
const ALL: Record<Lang, RegExp> = { en: /^All,/, ko: /^전체,/, zh: /^全部/ };

for (const [lang, theme, size, liquid] of [
  ["ko", "light", PHONE, true],
  ["ko", "dark", PHONE, true],
  ["ko", "light", DESKTOP, true],
  ["ko", "dark", DESKTOP, true],
  ["en", "light", PHONE, true],
  ["en", "dark", PHONE, true],
  ["en", "light", DESKTOP, true],
  ["en", "dark", DESKTOP, true],
  ["zh", "light", PHONE, true],
  ["en", "light", { width: 320, height: 640 }, false],
  ["en", "dark", DESKTOP, false],
] as const) {
  const name = `${lang}-${theme}-${size.width}${liquid ? "" : "-plain"}`;
  test(`the page and Home are whole and readable (${name})`, async ({ page }) => {
    await page.setViewportSize(size);
    const state = server(lang, { liquid });
    await signIn(page, { flags: FLAGS_ON, handler: handler(state), lang, theme });
    await page.goto("/today");
    const block = page.getByTestId("checklist-block");
    await expect(block.getByRole("heading")).toHaveText(NAME[lang]);
    await expect(block.getByRole("listitem")).toHaveCount(3);
    await expectTargets(block);
    expect(await misplaced(block)).toEqual([]);
    expect((await lowestContrast(block)).ratio).toBeGreaterThanOrEqual(4.5);
    expect(await horizontalOverflow(page)).toBe(0);
    if (SHOTS) {
      await hideBadge(page);
      await block.screenshot({ path: `${SHOTS}/home-card-${name}.png` });
    }

    await block.getByRole("link").first().click();
    const list = page.getByTestId("checklist-page");
    await expect(list.getByRole("heading", { level: 1 })).toHaveText(NAME[lang]);
    await expect(list.getByTestId("checklist-item")).toHaveCount(5);
    if (SHOTS) {
      await hideBadge(page);
      // Tall enough on a phone for the whole of Today above the tab bar.
      if (size.width < 600) await page.setViewportSize({ width: size.width, height: 1180 });
      await page.screenshot({ path: `${SHOTS}/page-today-${name}.png` });
      await page.setViewportSize(size);
    }
    await list.getByRole("radio", { name: ALL[lang] }).click();
    await expect(list.getByRole("heading", { level: 2 })).toHaveText(HEADS[lang]);
    // Everything open at once: the add line in use, an item's details, the folded list.
    await list.getByRole("textbox").focus();
    await list.locator("summary").first().click();
    await list.getByRole("textbox").focus();
    await list.getByRole("button", { name: WORDS[lang].quote }).first().click();
    await list.getByRole("textbox").fill(WORDS[lang].room);
    await expectTargets(list);
    expect(await misplaced(list)).toEqual([]);
    expect((await lowestContrast(list)).ratio).toBeGreaterThanOrEqual(4.5);
    expect(await horizontalOverflow(page)).toBe(0);
    const cut = await list.evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>("p, button, span, a, h1, h2")]
        .filter((el) => !el.closest(".sr-only") && el.getClientRects().length > 0)
        .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
        .filter((el) => getComputedStyle(el).overflowX !== "visible")
        .map((el) => el.textContent),
    );
    expect(cut, "words cut off").toEqual([]);
    if (SHOTS) {
      // The page scrolls inside <main>: a tall window shows all of it.
      await page.setViewportSize({ width: size.width, height: 1900 });
      await page.screenshot({ path: `${SHOTS}/page-all-${name}.png` });
    }
  });
}

for (const [home, theme, size] of [
  ["v3", "light", PHONE],
  ["v3", "dark", DESKTOP],
  ["v2", "light", DESKTOP],
  ["v2", "dark", PHONE],
] as const) {
  test(`the older Home has it too (${home}, ${theme}, ${size.width})`, async ({ page }) => {
    await page.setViewportSize(size);
    const state = server("ko", { liquid: false, home });
    const api = await signIn(page, {
      flags: FLAGS_ON,
      handler: handler(state),
      lang: "ko",
      theme,
    });
    await page.goto("/today");
    const block = page.getByTestId("checklist-block").filter({ visible: true });
    await expect(block).toHaveCount(1);
    await expect(block.getByRole("listitem")).toHaveCount(3);
    await expectTargets(block);
    expect(await misplaced(block)).toEqual([]);
    expect((await lowestContrast(block)).ratio).toBeGreaterThanOrEqual(4.5);
    expect(await horizontalOverflow(page)).toBe(0);
    if (SHOTS) {
      await block.screenshot({ path: `${SHOTS}/home-card-${home}-ko-${theme}-${size.width}.png` });
    }
    await block.getByRole("checkbox").first().click({ force: true });
    await expect.poll(() => api.writes("/api/checklist/report").length).toBe(1);
  });
}

test("tick, start and undo, each with one tap", async ({ page }) => {
  const state = server();
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state) });
  await page.goto("/today/checklist");
  const list = page.getByTestId("checklist-page");
  const row = (title: string) => list.getByTestId("checklist-item").filter({ hasText: title });

  await row("Dentist").getByRole("button", { name: "Start" }).click();
  await expect(row("Dentist")).toHaveAttribute("data-state", "doing");
  // It went to another group and kept the focus.
  await expect(row("Dentist")).toBeFocused();
  const place = () =>
    row("Dentist").evaluate((el) => el.closest("section")?.querySelector("h2")?.textContent);
  await row("Dentist").locator(".ck-tick").click();
  await expect(row("Dentist")).toHaveAttribute("data-state", "done");
  await expect(list.getByRole("status")).toHaveText("Done: Dentist");
  // It stays where it was, struck through, with Undo beside it.
  expect(await place()).toBe("Doing");
  const undo = row("Dentist").getByRole("button", { name: "Undo" });
  await expectTargets(row("Dentist"));
  if (SHOTS) {
    await hideBadge(page);
    await page.screenshot({ path: `${SHOTS}/undo-en-light-1280.png` });
  }
  await undo.focus();
  await page.keyboard.press("Enter");
  // Back to what it was, not to the start.
  await expect(row("Dentist")).toHaveAttribute("data-state", "doing");
  await expect(row("Dentist").getByRole("checkbox")).toBeFocused();
  expect(api.writes("/api/checklist/dentist").map((call) => call.body)).toEqual([
    { state: "doing" },
    { state: "done" },
    { state: "doing" },
  ]);
});

test("a ticked item goes to Done after five seconds, not while the keyboard is on it", async ({
  page,
}) => {
  await signIn(page, { flags: FLAGS_ON, handler: handler(server()) });
  await page.goto("/today/checklist");
  const row = page.getByTestId("checklist-item").filter({ hasText: "Dentist" });
  const folded = page.locator("details").filter({ hasText: "Dentist" });
  await page.getByRole("button", { name: "More for Dentist" }).focus();
  await row.getByRole("checkbox").focus();
  await page.keyboard.press("Space");
  await expect(row).toHaveAttribute("data-phase", "stays");
  await page.waitForTimeout(6500);
  await expect(row).toHaveAttribute("data-phase", "stays");
  await page.getByRole("link", { name: "Home" }).first().focus();
  await expect(folded).toHaveCount(1);
  await expect(folded.locator("summary")).toHaveText("Done today (2)");
  await folded.locator("summary").click();
  await row.getByRole("checkbox").focus();
  await page.keyboard.press("Space");
  await expect(row).toHaveAttribute("data-state", "todo");
  await expect(row).toBeFocused();
});

test("one line and Enter adds an item for today; a time says what it does", async ({ page }) => {
  const state = server();
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state) });
  await page.goto("/today/checklist");
  const line = page.getByRole("textbox", { name: "Add something to do" });
  // At rest it is one line.
  await expect(page.getByRole("button", { name: "Tomorrow", exact: true })).toHaveCount(0);
  await line.fill("Water the plants");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("checklist-item").filter({ hasText: "Water" })).toBeVisible();
  await expect(line).toBeFocused();
  await expect(line).toHaveValue("");

  await expect(page.getByText("Without a time, no notification.")).toBeVisible();
  await page.getByRole("button", { name: "Tomorrow", exact: true }).click();
  await page.getByLabel("Time", { exact: true }).fill("09:30");
  await expect(page.getByText("Klorn notifies you at this time.")).toBeVisible();
  await page.getByRole("button", { name: "Date…" }).click();
  await expect(page.getByLabel("Day", { exact: true })).toBeFocused();
  // No day, no question about the time.
  await page.getByLabel("Day", { exact: true }).fill("");
  await expect(page.getByLabel("Time", { exact: true })).toHaveCount(0);
  await page.getByLabel("Day", { exact: true }).fill(day(-1));
  await page.getByLabel("Time", { exact: true }).fill("09:30");
  await expect(page.getByText("This time has passed, so no notification.")).toBeVisible();
  await page.getByLabel("Day", { exact: true }).fill(day(1));
  await line.fill("Stand-up");
  await page.keyboard.press("Enter");
  await expect.poll(() => api.writes("/api/checklist").length).toBe(2);
  // Left empty, it folds again, and the click that left it is not lost.
  await page
    .getByTestId("checklist-item")
    .filter({ hasText: "Dentist" })
    .getByText("Start")
    .click();
  await expect(page.getByRole("button", { name: "Tomorrow", exact: true })).toHaveCount(0);
  await expect.poll(() => api.writes("/api/checklist/dentist").length).toBe(1);
  expect(api.writes("/api/checklist").map((call) => call.body)).toEqual([
    { title: "Water the plants", due: { date: day(0), time: null } },
    { title: "Stand-up", due: { date: day(1), time: "09:30" } },
  ]);
});

test("edit, later, move and delete, by keyboard", async ({ page }) => {
  const state = server();
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state) });
  await page.goto("/today/checklist");
  const more = page.getByRole("button", { name: "More for Dentist" });
  const pick = async (name: string) => {
    await more.press("Enter");
    const choice = page.getByRole("menuitem", { name });
    await choice.focus();
    await page.keyboard.press("Enter");
  };
  await pick("Edit");
  const title = page.getByRole("textbox", { name: "What to do" });
  await expect(title).toBeFocused();
  await title.fill("Dentist, second visit");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Dentist, second visit")).toBeVisible();
  const again = page.getByRole("button", { name: "More for Dentist, second visit" });
  await again.click();
  await expectTargets(page.getByRole("menu"));
  if (SHOTS) {
    await hideBadge(page);
    await page.screenshot({ path: `${SHOTS}/menu-en-light-1280.png` });
  }
  await page.getByRole("menuitem", { name: "Remind me tomorrow" }).click();
  await page.getByRole("button", { name: /^Dentist, second visit/ }).press("Enter");
  await expect(page.getByText(/^Notifies tomorrow 9:00/)).toBeVisible();
  await again.click();
  await page.getByRole("menuitem", { name: "Move to Work" }).click();
  await again.click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").or(page.getByRole("alertdialog")).getByText("Cancel").click();
  await expect(again).toBeVisible();
  await again.click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page
    .getByRole("dialog")
    .or(page.getByRole("alertdialog"))
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page.getByText("Dentist, second visit")).toHaveCount(0);
  expect(api.writes("/api/checklist/dentist").map((c) => [c.method, c.body])).toEqual([
    ["PATCH", { title: "Dentist, second visit", due: { date: day(0), time: null } }],
    ["PATCH", { area: "work" }],
    ["DELETE", null],
  ]);
});

test("a question and a suggestion wait for the person's answer", async ({ page }) => {
  const state = server();
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state) });
  await page.goto("/today/checklist");
  await expect(page.getByText(/Is it done\?/)).toBeVisible();
  await page.getByRole("button", { name: "Not yet" }).click();
  await expect(page.getByText(/Is it done\?/)).toHaveCount(0);
  const found = page.getByRole("region", { name: "Found in your mail" });
  await expect(found).toContainText("They aren't on your checklist until you add them.");
  expect(api.writes("/api/commitments/c1")).toEqual([]);
  await found.getByRole("button", { name: "Add" }).click();
  await expect(found).toHaveCount(0);
  expect(api.writes("/api/commitments/c1")[0].body).toEqual({ confirmed: true });
});

test("a notification opens its item with Done and Later on it", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const state = server("ko");
  await signIn(page, { flags: FLAGS_ON, handler: handler(state), lang: "ko" });
  // Tomorrow's item: not in Today's view.
  await page.goto("/today/checklist?item=room");
  const row = page.getByTestId("checklist-item").filter({ hasText: "회의실" });
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
  for (const name of ["끝냈어요", "1시간 뒤에 알림", "내일 알림"]) {
    await expect(row.getByRole("button", { name })).toBeVisible();
  }
  await expectTargets(row);
  if (SHOTS) {
    await hideBadge(page);
    await page.screenshot({ path: `${SHOTS}/opened-ko-light-390.png` });
  }
  await page.goto("/today/checklist?item=deleted");
  await expect(page.getByText("그 알림의 할 일은 이제 체크리스트에 없어요.")).toBeVisible();
});

test("a refused change is put back and said", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/status of 503|API 503/);
  await signIn(page, { flags: FLAGS_ON, handler: handler(server("en", { fail: true })) });
  await page.goto("/today/checklist");
  const row = page.getByTestId("checklist-item").filter({ hasText: "Dentist" });
  await row.getByRole("checkbox").click({ force: true });
  await expect(page.getByText(/That didn't work/)).toBeVisible();
  await expect(row).toHaveAttribute("data-state", "todo");
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("a mail is added from Home and from Mail", async ({ page }) => {
  const state = server("en", { waiting: true });
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state), lane: "PUSH" });
  await page.goto("/today");
  // Beside an open mail Home shows the next one only.
  await expect(page.getByTestId("checklist-block").getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "Add to checklist" }).click();
  await expect(page.getByText("Added to your checklist")).toBeVisible();
  await page.goto("/email/e1");
  await page
    .getByRole("toolbar", { name: "Mail actions" })
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Add to checklist" }).click();
  await expect.poll(() => api.writes("/api/checklist/from-mail").length).toBe(2);
  expect(api.writes("/api/checklist/from-mail")[1].body).toEqual({ emailId: "e1" });
});

test("not open to the user: nothing shows, nothing is asked, the page goes Home", async ({
  page,
}) => {
  const state = server("en", { open: false });
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state) });
  await page.goto("/today/checklist");
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByTestId("people-home")).toBeVisible();
  await expect(page.getByTestId("checklist-block")).toHaveCount(0);
  expect(api.calls.filter((call) => call.path.startsWith("/api/checklist"))).toEqual([]);
});
