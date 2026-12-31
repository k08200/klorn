import type { Page } from "@playwright/test";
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
  test,
} from "./support/mail-cleanup";

/**
 * The user's own matters in QUEUE on Home (HOME_QUEUE_MINE_ENABLED): their faces
 * stand after the urgent one, their mail keeps the QUEUE chip, and Done takes
 * one off Home. Every API call is mocked, every mail is made up.
 */

const PEOPLE = {
  ...FLAGS_ON,
  shellV3: true,
  mailV3: true,
  peopleHome: true,
  calendarV2: true,
} as unknown as Flags;

const NOW = new Date(2026, 11, 30, 11, 20);
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

type Row = [name: string, subject: string, body: string, why: string];
const WORDS: Record<Lang, { rows: [Row, Row, Row, Row]; done: string; said: string }> = {
  ko: {
    rows: [
      [
        "박서연",
        "계약서 오늘 확인 부탁드립니다",
        "오늘 6시까지 확인 부탁드립니다.",
        "오늘 안에 답해야 해요",
      ],
      [
        "정하늘",
        "표지 색 둘 중에 골라 주세요",
        "안녕하세요. 표지 시안 두 가지를 준비했습니다.\n남색과 크림색 중에 어느 쪽이 좋으신가요?\n정해 주시면 인쇄소에 넘기겠습니다.",
        "내가 정해 줘야 하는 메일이에요.",
      ],
      [
        "최민지",
        "단체 주문 가격이 궁금해요",
        "머그컵 60개를 주문하면 얼마인가요?",
        "내 답을 기다리는 메일이에요.",
      ],
      [
        "도메인나라",
        "도메인이 1월 12일에 만료됩니다",
        "갱신하지 않으면 주소를 쓸 수 없습니다.",
        "내가 직접 해야 하고, 놓치면 손해가 있어요.",
      ],
    ],
    done: "처리했어요",
    said: "홈에서 뺐어요. 메일은 그대로 있어요.",
  },
  en: {
    rows: [
      ["Dana Park", "Contract today", "Please check it by 6 pm today.", "Needs an answer today"],
      [
        "Sam Ellis",
        "Pick one of two covers",
        "Hi, two cover drafts are ready.\nDo you prefer the navy one or the cream one?\nOnce you choose, I'll send it to print.",
        "Waiting for your decision.",
      ],
      [
        "Ari Mills",
        "Price for a group order",
        "How much would 60 mugs cost?",
        "Waiting for your answer.",
      ],
      [
        "Domain House",
        "Your domain expires on 12 January",
        "If you do not renew it, the address stops working.",
        "You need to act on this, or you lose something.",
      ],
    ],
    done: "Done",
    said: "Done. It's off Home; the mail stays in Mail.",
  },
  zh: {
    rows: [
      ["林晓", "合同请今天确认", "请在今天下午六点前确认。", "今天需要回复"],
      [
        "周宁",
        "两款封面请选一款",
        "您好，两款封面已经做好。\n深蓝色和米色，您更喜欢哪一款？\n您定下来后我就送去印刷。",
        "需要你来决定。",
      ],
      ["陈安", "想问一下团购价格", "订60个杯子要多少钱？", "对方在等你的回复。"],
      [
        "域名之家",
        "您的域名将于1月12日到期",
        "如不续费，该地址将无法使用。",
        "需要你亲自处理，错过会有损失。",
      ],
    ],
    done: "已处理",
    said: "已从首页移除，邮件仍保留。",
  },
};

const TURN: Record<Lang, [headline: string, label: string]> = {
  ko: ["내 차례인 일이 4개 있어요", "내 차례예요"],
  en: ["Your turn: 4", "Your turn"],
  zh: ["轮到你的有 4 件", "轮到你"],
};

async function open(page: Page, lang: Lang, width: number, failDone = false) {
  const { rows } = WORDS[lang];
  const settled = new Set<string>();
  const items = rows.map(([name, title, , why], i) => ({
    id: `${i ? "queueMail" : "pushMail"}:e-${i}`,
    kind: i ? "queueMail" : "pushMail",
    sourceId: `e-${i}`,
    title,
    why,
    from: `${name} <p${i}@mail.example>`,
    tier: i ? "QUEUE" : "PUSH",
    inboxAccountId: null,
    inboxLabel: null,
    primaryAction: i === 3 ? "open" : "reply",
    href: `/email/e-${i}`,
    at: hoursAgo(i * 5 + 1),
    overdue: false,
  }));
  const handler: Handler = (call) => {
    const done = /^\/api\/inbox\/firewall\/email\/(e-\d)\/dismiss$/.exec(call.path);
    if (done && call.method === "POST") {
      if (failDone) return { status: 500, body: { error: "no" } };
      settled.add(done[1]);
      return { body: { ok: true, itemId: "a-1", alreadyClear: false } };
    }
    if (call.method !== "GET") return undefined;
    if (call.path === "/api/auth/me") {
      return { body: { user: { ...signedInUser(PEOPLE), entitled: false } } };
    }
    if (call.path === "/api/today/needs-you") {
      const left = items.filter(({ sourceId }) => !settled.has(sourceId));
      const body = {
        items: left,
        needsYouCount: left.length,
        incomplete: [],
        generatedAt: NOW.toISOString(),
      };
      return { body };
    }
    const id = /^\/api\/email\/e-(\d)(\/caution)?$/.exec(call.path);
    if (!id) return undefined;
    if (id[2]) return { body: { emailId: `e-${id[1]}`, caution: null } };
    const [name, subject, text] = rows[Number(id[1])];
    return {
      body: {
        id: `e-${id[1]}`,
        gmailId: `g-${id[1]}`,
        threadId: null,
        linkedInboxAccountId: null,
        from: `${name} <p${id[1]}@mail.example>`,
        senderEmail: `p${id[1]}@mail.example`,
        to: "me@work.example",
        subject,
        body: text,
        snippet: null,
        date: hoursAgo(Number(id[1]) * 5 + 1),
        attachments: [],
      },
    };
  };
  await page.clock.setFixedTime(NOW);
  await page.setViewportSize({ width, height: width < 600 ? 844 : 800 });
  await signIn(page, { flags: PEOPLE, lang, handler, lane: "ALL" });
  await page.goto("/today");
  await expect(page.getByTestId("people-face")).toHaveCount(4);
  return settled;
}

for (const lang of ["ko", "en", "zh"] as const) {
  for (const width of [1280, 390]) {
    test(`own QUEUE mail stands below the urgent one, and Done takes it off, ${lang} ${width}`, async ({
      page,
    }) => {
      const { rows, done, said } = WORDS[lang];
      const settled = await open(page, lang, width);
      const faces = page.getByTestId("people-face");
      for (const [i, [name]] of rows.entries()) await expect(faces.nth(i)).toContainText(name);
      // The domain firm waits for no answer, so the strip says whose turn it is.
      await expect(page.getByTestId("people-headline")).toHaveText(TURN[lang][0]);
      await expect(page.locator(".ph-group-label").first()).toHaveText(TURN[lang][1]);
      // No Done on the PUSH mail: it leaves by the rules it had.
      const button = page.getByRole("button", { name: done, exact: true });
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(button).toHaveCount(0);
      await faces.nth(1).click();
      await expect(page.getByText(rows[1][3])).toBeVisible();
      await expect(button).toBeVisible();
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
      await shot(page, `own-queue-${lang}-${width}`);
      await faces.nth(3).click();
      await expect(page.getByText(rows[3][3])).toBeVisible();
      // Nobody reads an answer to a notice.
      await expect(button).toHaveClass(/ph-primary/);
      await shot(page, `own-queue-notice-${lang}-${width}`);
      await button.click();
      await expect(page.getByText(said)).toBeVisible();
      await expect(faces).toHaveCount(3);
      expect([...settled]).toEqual(["e-3"]);
    });
  }
}

test("a Done that failed says so and keeps the mail", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/\[client error\]|status of 500/);
  await open(page, "en", 1280, true);
  await page.getByTestId("people-face").nth(2).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("Couldn't mark it done. Try again.")).toBeVisible();
  await expect(page.getByTestId("people-face")).toHaveCount(4);
});

test("Done while Klorn updates: own words, and the second press works", async ({
  page,
  consoleGuard,
}) => {
  consoleGuard.allow(/\[client error\]|status of 503/);
  const settled = await open(page, "ko", 1280);
  let refuse = true;
  await page.route("**/api/inbox/firewall/email/*/dismiss", (route) =>
    refuse
      ? route.fulfill({
          status: 503,
          json: { error: "Klorn is restarting.", code: "RESTARTING" },
        })
      : route.fallback(),
  );
  await page.getByTestId("people-face").nth(2).click();
  const done = page.getByRole("button", { name: "처리했어요", exact: true });
  await done.click();
  await expect(page.getByText(/^Klorn을 업데이트하는 중이에요. 아무것도/)).toBeVisible();
  await expect(page.getByTestId("people-face")).toHaveCount(4);
  await shot(page, "write-restarting-done");
  refuse = false;
  await done.click();
  await expect(page.getByTestId("people-face")).toHaveCount(3);
  expect([...settled]).toEqual(["e-2"]);
});
