import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  type Flags,
  type Handler,
  horizontalOverflow,
  type Lang,
  listMail,
  mailbox,
  shot,
  signedInUser,
  signIn,
  type Theme,
  test,
} from "./support/mail-cleanup";

/**
 * Mail under PEOPLE_HOME (founder design v10, picture 3): with no mail open the
 * list is a table over the whole sheet; opening one brings the split back
 * around the same list. Every API call is mocked, with made-up mail.
 */

const PEOPLE = {
  ...FLAGS_ON,
  shellV3: true,
  mailV3: true,
  peopleHome: true,
  dueDigest: true,
} as unknown as Flags;

const today = (hour: number, minute = 0) => {
  const at = new Date();
  at.setHours(hour, minute, 0, 0);
  return at.toISOString();
};
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

type Row = [name: string, address: string, tier: string, subject: string, snippet: string];
const ROWS: Row[] = [
  [
    "박서연",
    "seoyeon@hanbit.example",
    "PUSH",
    "계약서 수정본, 오늘 확인 가능할까요?",
    "지급일이 45일로 바뀌었어요",
  ],
  [
    "정하늘",
    "haneul@orbit.example",
    "PUSH",
    "면접 가능 시간 회신 요청",
    "가능한 시간 두 개를 알려달래요",
  ],
  ["이준호", "junho@mirae.example", "MEETING", "커피챗 어떠세요?", "그 시간은 비어 있어요"],
  [
    "챌린지 운영팀",
    "news@challenge.example",
    "QUEUE",
    "챌린지 접수가 일주일 남았어요",
    "아직 접수하지 않았어요",
  ],
  ["최민지", "minji@studio.example", "PUSH", "명함 견적 문의드립니다", "500장 가격과 제작 기간"],
  ["구독 관리팀", "billing@service.example", "INFO", "구독이 12월 29일에 갱신돼요", ""],
  ["동네 소식", "news@town.example", "SILENT", "이번 주 우리 동네 인기 글", ""],
  [
    "취업 행사 사무국",
    "notifications@event.example",
    "QUEUE",
    "이력서를 1월 29일까지 내주세요",
    "",
  ],
  ["카드사", "no-reply@card.example", "INFO", "카드 유효기간이 곧 끝나요", "새 카드 신청 안내"],
  ["디자인 뉴스레터", "newsletter@design.example", "SILENT", "이번 주에 읽을 글 다섯 개", ""],
  ["회계 서비스", "receipts@books.example", "INFO", "11월 영수증이 준비됐어요", ""],
];
const MAIL = ROWS.map(([name, address, tier, subject, snippet], i) =>
  listMail(`e-${i + 1}`, subject, {
    from: `${name} <${address}>`,
    senderEmail: address,
    tier,
    snippet,
    isRead: i > 4,
    attachmentCount: i === 0 ? 1 : 0,
    linkedInboxAccountId: i % 3 === 2 ? "naver" : null,
    date: i < 4 ? new Date(Date.now() - (i + 1) * 600_000).toISOString() : daysAgo(i - 3),
  }),
);

const need = (i: number, kind: string, at: string) => ({
  id: `${kind}:e-${i}`,
  kind,
  sourceId: `e-${i}`,
  title: ROWS[i - 1][3],
  why: "",
  from: `${ROWS[i - 1][0]} <${ROWS[i - 1][1]}>`,
  tier: "PUSH",
  inboxAccountId: null,
  inboxLabel: null,
  primaryAction: "reply",
  href: `/email/e-${i}`,
  at,
  overdue: false,
});

const lane = (total: number, unread: number) => ({ total, unread, threads: total });

function api(accounts = 2): Handler {
  const box = mailbox(MAIL).handler;
  const inboxes = [
    {
      id: null,
      kind: "primary",
      email: "nora@work.example",
      label: "회사 Gmail",
      provider: "GOOGLE",
      needsReconnect: false,
      purpose: null,
    },
    {
      id: "naver",
      kind: "linked",
      email: "nora@naver.example",
      label: "네이버",
      provider: "NAVER",
      needsReconnect: false,
      purpose: null,
    },
  ].slice(0, accounts);
  const fixed: Record<string, unknown> = {
    "/api/today/needs-you": {
      needsYouCount: 3,
      items: [
        need(1, "replyDeadline", today(23)),
        need(2, "pushMail", daysAgo(0)),
        need(5, "pushMail", daysAgo(2)),
      ],
      incomplete: [],
      generatedAt: daysAgo(0),
    },
    "/api/commitments/due-soon": {
      items: [
        {
          id: "c-1",
          title: "Entry",
          dueAt: daysAgo(-3),
          dueText: "",
          dueBucket: "thisWeek",
          dueDays: 3,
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
    "/api/email/inboxes": { inboxes },
    "/api/email/lane-counts": {
      source: "gmail",
      counts: {
        PUSH: lane(3, 3),
        MEETING: lane(1, 1),
        QUEUE: lane(10, 1),
        INFO: lane(16, 0),
        SILENT: lane(12, 0),
      },
    },
    "/api/calendar": { events: [] },
    "/api/notifications": { notifications: [], unread: 0 },
    "/api/email/e-2": {
      ...MAIL[1],
      threadId: null,
      cc: null,
      body: "Two times that suit you, please.",
      renderHtml: null,
      unsubscribe: null,
      attachments: [],
    },
  };
  return (call) => {
    if (call.path === "/api/auth/me") {
      return { body: { user: { ...signedInUser(PEOPLE), entitled: true } } };
    }
    if (call.method === "GET" && call.path in fixed) return { body: fixed[call.path] };
    return box(call);
  };
}

async function open(
  page: Page,
  options: { lang?: Lang; theme?: Theme; width?: number; height?: number; accounts?: number } = {},
) {
  const { lang = "ko", theme = "light", width = 1600, height = 900, accounts } = options;
  await page.setViewportSize({ width, height });
  const mock = await signIn(page, {
    flags: PEOPLE,
    lang,
    theme,
    lane: "ALL",
    handler: api(accounts),
  });
  await page.goto("/email");
  await expect(rows(page).first()).toBeVisible();
  return mock;
}
const rows = (page: Page) => page.getByTestId("mail-row");
const row = (page: Page, i: number) => rows(page).nth(i - 1);

/** Nothing on the first row is folded away, cut at the window or on top of another cell. */
async function expectCells(page: Page, width: number) {
  const seen: { name: string; x: number; y: number; width: number; height: number }[] = [];
  for (const [name, least] of [
    [".ph-face", 30],
    [".ph-mail-row-name", 30],
    [".lane-chip", 30],
    [".ph-mail-row-subject", 200],
    [".ph-mail-row-due", 50],
    [".ph-mail-row-time", 40],
  ] as const) {
    const at = await row(page, 1).locator(name).boundingBox();
    if (!at) throw new Error(`${name} is not drawn`);
    expect(at.width, name).toBeGreaterThan(least);
    expect(at.x + at.width, name).toBeLessThanOrEqual(width);
    for (const other of seen) {
      const apart =
        at.x >= other.x + other.width - 1 ||
        other.x >= at.x + at.width - 1 ||
        at.y >= other.y + other.height - 1 ||
        other.y >= at.y + at.height - 1;
      expect(apart, `${name} over ${other.name}`).toBe(true);
    }
    seen.push({ name, ...at });
  }
  const due = row(page, 1).locator(".ph-mail-row-due");
  expect(await due.evaluate((e) => e.scrollWidth - e.clientWidth), "deadline cut").toBe(0);
}

test("the list is a table: faces for people, a deadline, the account", async ({ page }) => {
  await open(page);
  await expect(rows(page)).toHaveCount(ROWS.length);
  await expect(row(page, 1)).toHaveAttribute("data-row-density", "table");
  // One line each, over the whole sheet: no empty reader beside it.
  const box = await row(page, 1).boundingBox();
  expect(box?.width).toBeGreaterThan(1500);
  expect(box?.height).toBeLessThan(60);
  await expect(page.getByRole("separator")).toBeHidden();

  await expectCells(page, 1600);

  // People have a face; a newsletter and a no-reply address have none.
  for (const i of [1, 2, 3, 5]) await expect(row(page, i).locator(".ph-face")).toHaveCount(1);
  for (const i of [4, 6, 7, 8, 9, 10, 11]) {
    await expect(row(page, i).locator(".ph-face")).toHaveCount(0);
  }
  // Every row has its lane tag.
  await expect(page.locator(".ph-mail-row .lane-chip")).toHaveCount(ROWS.length);

  // Red is today's deadline only; mail without a deadline says nothing there.
  const due = (i: number) => row(page, i).locator(".ph-mail-row-due");
  await expect(due(1)).toContainText("오후 11시");
  await expect(due(1).locator(".ph-red")).toHaveCount(1);
  await expect(due(4)).not.toBeEmpty();
  await expect(due(4).locator(".ph-red")).toHaveCount(0);
  await expect(due(2)).toBeEmpty();

  await expect(row(page, 1).locator(".ph-mail-row-account")).toHaveText("회사 Gmail");
  await expect(row(page, 3).locator(".ph-mail-row-account")).toHaveText("네이버");
  // One rule between two rows, from the first cell to the last.
  const rules = await page.locator(".ph-mail li").evaluateAll((items) =>
    items.map((item) => {
      const cells = item.querySelector(".ph-mail-row-cells");
      const own = getComputedStyle(item);
      return [
        Number.parseFloat(own.borderTopWidth) + Number.parseFloat(own.borderBottomWidth),
        cells ? Number.parseFloat(getComputedStyle(cells).borderTopWidth) : -1,
      ];
    }),
  );
  expect(rules).toHaveLength(ROWS.length);
  for (const [item, cells] of rules) {
    expect(item).toBe(0);
    expect(cells).toBeGreaterThan(0);
    expect(cells).toBeLessThanOrEqual(1);
  }
  await expect(row(page, 4).locator(".lane-chip")).toHaveCSS(
    "background-color",
    "rgb(249, 233, 200)",
  );
  await shot(page, "people-mail-ko-1600");
});

test("one account has no account column", async ({ page }) => {
  await open(page, { accounts: 1 });
  await expect(page.locator(".ph-mail-row-account")).toHaveCount(0);
});

for (const chosen of [false, true]) {
  test(`a narrow window with a mouse shows the subject${chosen ? ", compact chosen" : ""}`, async ({
    page,
  }) => {
    if (chosen) await page.addInitScript(() => localStorage.setItem("klorn.density", "compact"));
    await open(page, { width: 1280, height: 800 });
    for (const width of [480, 390]) {
      // Narrowed while open: the row follows.
      await page.setViewportSize({ width, height: 800 });
      await expect(row(page, 1)).toHaveAttribute("data-row-density", "default");
      await shot(page, `people-mail-mouse-${width}${chosen ? "-compact" : ""}`);
      for (const i of [1, 3]) {
        const line = await row(page, i).boundingBox();
        const words = row(page, i).getByText(ROWS[i - 1][3]);
        const subject = await words.boundingBox();
        const room = await words.locator("..").boundingBox();
        const lane = await row(page, i).locator(".lane-chip").boundingBox();
        if (!line || !subject || !room || !lane) throw new Error("not drawn");
        expect(room.width, `the subject's room in row ${i}`).toBeGreaterThanOrEqual(line.width / 2);
        // And these subjects are short enough to be read whole.
        expect(subject.x + subject.width).toBeLessThanOrEqual(room.x + room.width);
        expect(lane.x + lane.width, `lane of row ${i}`).toBeLessThanOrEqual(line.x + line.width);
      }
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    }
  });
}

test("a row works as before: open, back, pick, done", async ({ page }) => {
  const mock = await open(page, { width: 1200, height: 800 });
  await shot(page, "people-mail-ko-1200");
  await row(page, 2).getByRole("link").click();
  // The mail opens beside the same list, now a column.
  await expect(page.getByText("Two times that suit you, please.").first()).toBeVisible();
  await expect(page.getByRole("separator", { name: /./ }).first()).toBeVisible();
  expect((await row(page, 1).boundingBox())?.width).toBeLessThan(500);
  // All lanes, "All" too, on one line.
  const lanes = await page.getByTestId("lane-switcher").getByRole("radio").all();
  expect(lanes).toHaveLength(6);
  const tops = await Promise.all(lanes.map(async (lane) => (await lane.boundingBox())?.y));
  expect(new Set(tops).size).toBe(1);
  await shot(page, "people-mail-open");
  // Reply brings its box into view inside the mail: the window itself stays where it is.
  await page.getByRole("button", { name: /^답장/ }).first().click();
  await expect(page.locator("textarea:focus, input:focus")).toBeVisible();
  expect(await page.locator(".ph-frame").evaluate((frame) => frame.scrollTop)).toBe(0);
  await page.goBack();
  await expect(row(page, 1)).toHaveAttribute("data-row-density", "table");

  // The checkbox lies over the face and the row's own actions come with the mouse.
  await row(page, 3).hover();
  await shot(page, "people-mail-hover");
  await row(page, 3).getByRole("checkbox").click();
  await expect(row(page, 3).getByRole("checkbox")).toBeChecked();
  await expect(page).toHaveURL(/\/email$/);
  await shot(page, "people-mail-picked");
  await row(page, 3).getByRole("checkbox").click();
  await row(page, 3).hover();
  await row(page, 3).getByRole("button", { name: "완료" }).click();
  await expect(rows(page)).toHaveCount(ROWS.length - 1);
  expect(mock.writes("/api/email/actions")).toHaveLength(1);
});

test("the header keeps search, filters, accounts and compose", async ({ page }) => {
  await open(page, { lang: "en", width: 1200, height: 800 });
  const lanes = page.getByTestId("lane-switcher").getByRole("radio");
  await expect(lanes.first()).toHaveText("All");
  await expect(lanes.first()).toBeChecked();
  await expect(lanes.nth(1)).toHaveText("Push3");
  await lanes.nth(1).click();
  await expect(lanes.nth(1)).toBeChecked();
  await page.keyboard.press("ArrowLeft");
  await expect(lanes.first()).toBeChecked();

  // The search field opens from its magnifier, for the mouse and the keyboard.
  const field = page.locator(".ph-mail-search");
  const round = (await field.boundingBox())?.width ?? 999;
  expect(round).toBeLessThan(50);
  // Closed, none of its words is in the button: they begin where it ends.
  const words = await field.getByRole("combobox").evaluate((el) => {
    const style = getComputedStyle(el);
    return Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.borderLeftWidth);
  });
  expect(words).toBeGreaterThanOrEqual(round);
  await field.click();
  await expect(field.getByRole("combobox")).toBeFocused();
  // Open, a hint that does not fit ends with dots.
  await expect(field.getByRole("combobox")).toHaveCSS("text-overflow", "ellipsis");
  await field.getByRole("combobox").fill("contract");
  expect((await field.boundingBox())?.width).toBeGreaterThan(200);
  await shot(page, "people-mail-search");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "More" }).first().click();
  await expect(page.getByRole("menuitemradio", { name: "Unread" })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: "nora@naver.example" })).toBeVisible();
  await shot(page, "people-mail-more");
  await page.getByRole("menuitemradio", { name: "Unread" }).click();
  // A filter that is on is written out, and one click takes it off.
  const clear = page.getByRole("button", { name: /^Clear filters/ });
  await clear.click();
  await expect(clear).toHaveCount(0);

  await page.getByRole("button", { name: "Compose" }).click();
  await expect(
    page
      .getByRole("dialog")
      .or(page.getByRole("region", { name: /new/i }))
      .first(),
  ).toBeVisible();
});

for (const [width, height] of [
  [1000, 700],
  [760, 620],
  [600, 700],
] as const) {
  test(`fits a window ${width} wide`, async ({ page }) => {
    await open(page, { width, height });
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await expectCells(page, width);
    await shot(page, `people-mail-${width}`);
  });
}

test("the last mail scrolls clear of the tab bar", async ({ page }) => {
  await open(page, { width: 480, height: 620 });
  await page.locator("#main").evaluate((main) => main.scrollTo(0, main.scrollHeight));
  const last = await rows(page).last().boundingBox();
  const bar = await page.getByRole("navigation").last().boundingBox();
  if (!last || !bar) throw new Error("not drawn");
  expect(bar.y).toBeGreaterThan(400);
  expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
  await shot(page, "people-mail-480-end");
});

test("dark, and a phone keeps its own list", async ({ page }) => {
  await open(page, { theme: "dark" });
  await shot(page, "people-mail-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".ph-mail-row")).toHaveCount(0);
  await expect(rows(page).first()).toBeVisible();
  await shot(page, "people-mail-phone");
});
