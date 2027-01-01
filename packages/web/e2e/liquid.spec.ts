import type { Locator, Page } from "@playwright/test";
import {
  test as base,
  expect,
  FLAGS_ON,
  listMail,
  mailbox,
  shot,
  signedInUser,
  signIn,
} from "./support/mail-cleanup";

/** Liquid glass (LIQUID_GLASS, app/liquid.css): looks only, off by default. */

/** A phone lays its scroll bar over the page and is touched; a small desktop window
    keeps 15 px free for it. Firefox cannot be told to be a phone. */
const isPhone = (title: string) => /phone|390/.test(title);
const test = base.extend({
  isMobile: async ({ browserName }, use, { title }) => {
    await use(browserName !== "firefox" && isPhone(title));
  },
  hasTouch: async ({ browserName: _ }, use, { title }) => {
    await use(isPhone(title));
  },
});

test.use({ serviceWorkers: "block", locale: "ko-KR" });

const PEOPLE = [
  ["e-1", "김하늘 <haneul@hanbit.example>", "계약서 수정안 확인 부탁드립니다"],
  ["e-2", "박서준 <seojun@example.com>", "수요일 미팅 시간"],
  ["e-3", "이수아 <sua@example.com>", "견적 요청"],
  ["e-4", "Dana Park <dana@example.com>", "Renewal terms"],
  ["e-5", "정민호 <minho@example.com>", "세금계산서"],
] as const;
const BODY =
  "안녕하세요.\n\n지난주에 말씀드린 계약서 수정안을 보내드립니다. 지급 조건을 30일에서 45일로 바꾸고 싶습니다. 나머지 조항은 그대로입니다.\n\n오늘 오후 6시까지 답을 주시면 바로 진행하겠습니다.\n\n감사합니다.\n김하늘 드림";

/** Long enough to pass behind every bar. */
const LONG = Array.from(
  { length: 14 },
  (_, i) =>
    `${i + 1}. 지급 조건과 납품 일정은 아래와 같습니다. 1차 납품은 1월 12일이고, 2차 납품은 1월 26일입니다. 검수는 납품일부터 닷새 안에 마치고, 문제가 있으면 바로 알려 주시기 바랍니다. 자세한 내용은 붙임 문서를 봐 주세요.`,
).join("\n\n");

/** What the Settings pages ask for, so that each is drawn whole. */
const SETTINGS: Record<string, unknown> = {
  "/api/teams": { teams: [] },
  "/api/email/accounts/health": { accounts: [] },
  "/api/email/rules/pins": { pins: [] },
  "/api/email/senders/blocks": { blocks: [] },
  "/api/keys": { keys: [] },
  "/api/mcp-oauth/grants": { apps: [] },
  "/api/telegram/link": { linked: false },
  "/api/autonomy/contacts": { grants: [], suggestions: [], inboxes: [], autoSend: "on" },
  "/api/feedback/policy-candidates": { since: "2027-01-01T00:00:00.000Z", candidates: [] },
  "/api/billing/models": {
    activeModel: "",
    hasAnthropicApiKey: false,
    hasGeminiApiKey: false,
    availableModels: [],
    selectedModel: null,
  },
  "/api/billing/status": {
    plan: "PRO",
    planName: "Pro",
    messageCount: 12,
    tokenUsage: 3400,
    estimatedCost: 0.2,
    stripeId: null,
  },
  "/api/usage": {
    period: "month",
    since: "2027-01-01T00:00:00.000Z",
    summary: {
      totalTokens: 3400,
      totalPromptTokens: 3000,
      totalCompletionTokens: 400,
      totalCost: 0.2,
      messageCount: 12,
    },
    daily: [],
  },
  "/api/usage/conversations": { conversations: [] },
};

async function open(
  page: Page,
  path: string,
  { glass = true, dark = false, lang = "ko" as "ko" | "en", entitled = false } = {},
) {
  const six = new Date();
  six.setHours(18, 0, 0, 0);
  const items = PEOPLE.map(([id, from, title], i) => ({
    id: `pushMail:${id}`,
    kind: "pushMail",
    sourceId: id,
    title,
    why: "답을 기다리고 있어요",
    from,
    tier: "PUSH",
    inboxAccountId: null,
    inboxLabel: null,
    primaryAction: "reply",
    href: `/email/${id}`,
    at: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
    overdue: false,
  }));
  const mail = {
    ...listMail("e-1", PEOPLE[0][2]),
    from: PEOPLE[0][1],
    senderEmail: "haneul@hanbit.example",
    threadId: null,
    cc: null,
    body: path.startsWith("/email/") ? `${BODY}\n\n${LONG}\n\n마지막 줄입니다.` : BODY,
    renderHtml: null,
    unsubscribe: null,
    attachments: [],
    canForward: true,
    canReply: true,
  };
  const me = {
    ...signedInUser(FLAGS_ON),
    mailV3: true,
    shellV3: true,
    peopleHome: true,
    calendarV2: true,
    liquidGlass: glass,
    webForward: true,
  };
  const box = mailbox(
    [
      ...PEOPLE.map(([id, , title]) => listMail(id, title)),
      // Enough to scroll.
      ...Array.from({ length: 25 }, (_, i) => listMail(`m-${i}`, `납품 일정과 견적 확인 ${i + 1}`)),
    ],
    (call) => {
      if (call.path === "/api/auth/me") return { body: { user: { ...me, entitled } } };
      if (call.method === "GET" && call.path in SETTINGS) return { body: SETTINGS[call.path] };
      if (call.path === "/api/calendar/calendars") {
        return { body: { accounts: [], defaultRef: null } };
      }
      if (/^\/api\/calendar$/.test(call.path) && call.method === "GET") {
        const at = (hour: number) => new Date(new Date().setHours(hour, 0, 0, 0)).toISOString();
        const base = { description: null, location: null, allDay: false, color: null };
        return {
          body: {
            events: [
              {
                id: "v-1",
                title: "디자인 리뷰",
                ...base,
                startTime: at(10),
                endTime: at(11),
                readOnly: false,
              },
              {
                id: "v-2",
                title: "투자자 미팅",
                ...base,
                startTime: at(14),
                endTime: at(15),
                readOnly: false,
              },
            ],
          },
        };
      }
      if (call.path === "/api/today/needs-you") {
        return { body: { items, needsYouCount: 5, incomplete: [], generatedAt: "" } };
      }
      if (/^\/api\/email\/e-\d$/.test(call.path)) return { body: mail };
      // A sent mail waits, so the Undo bar stands.
      if (call.path === "/api/email/compose" && call.method === "POST") {
        const sendAt = new Date(Date.now() + 30_000).toISOString();
        return { status: 202, body: { held: true, outboxId: "h-1", sendAt, delaySeconds: 30 } };
      }
      if (call.path === "/api/email/outbox/h-1") {
        return {
          body: { outboxId: "h-1", status: "HELD", sendAt: null, errorCode: null, result: null },
        };
      }
      if (call.path === "/api/email/e-1/forward") {
        const text = { subject: "Fwd: Contract", text: BODY, complete: true };
        return { body: { ...text, textHash: "a".repeat(64) } };
      }
      if (/\/next$/.test(call.path)) return { body: { next: null } };
      if (/\/reader-context$/.test(call.path)) {
        return {
          body: {
            tier: "PUSH",
            tierReason: null,
            linkedInboxAccountId: null,
            firstContact: false,
            repliedCount: null,
            senderLabel: null,
            newerId: null,
            olderId: null,
          },
        };
      }
      if (/\/caution$/.test(call.path)) return { body: { emailId: "e-1", caution: null } };
      if (/\/answer-choices$/.test(call.path)) {
        return {
          body: {
            emailId: "e-1",
            to: "haneul@hanbit.example",
            subject: "Re: 계약서",
            question: "지급 조건을 45일로 바꿔도 될까요?",
            change: { label: "지급 조건", from: "30일", to: "45일" },
            highlights: ["45일"],
            choices: [
              { label: "좋다고 답하기", reply: "네, 45일로 바꾸는 데 동의합니다." },
              { label: "30일을 유지하자고 답하기", reply: "30일 조건을 유지했으면 합니다." },
            ],
            cached: false,
          },
        };
      }
      return undefined;
    },
  );
  await page.addInitScript(
    (theme) => localStorage.setItem("klorn-theme", theme),
    dark ? "dark" : "light",
  );
  if (dark) await page.emulateMedia({ colorScheme: "dark" });
  await signIn(page, {
    flags: FLAGS_ON,
    lang,
    ...(dark ? { theme: "dark" as const } : {}),
    handler: box.handler,
  });
  await page.goto(path);
  await expect(page.locator("#main")).toBeVisible();
  if (glass) await expect(page.locator("html")).toHaveAttribute("data-liquid");
  await page.waitForTimeout(800);
}

/** The lowest contrast of each text against every pixel really drawn behind it. */
async function contrasts(page: Page, selector: string) {
  // Without the fades: neither a colour on its way back from the last measurement
  // is read, nor are the words still there when the picture is taken.
  await page.evaluate(() => {
    if (document.querySelector("[data-still]")) return;
    const still = document.createElement("style");
    still.setAttribute("data-still", "");
    still.textContent =
      "*, *::before, *::after { transition: none !important; animation: none !important; }";
    document.head.append(still);
  });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  const texts = await page.locator(selector).evaluateAll((all) =>
    all.flatMap((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const { left, top, width, height } = range.getBoundingClientRect();
      const seen =
        width > 2 &&
        left >= 0 &&
        top >= 0 &&
        left + width <= innerWidth &&
        top + height <= innerHeight;
      // A picture letter has its own colours, and is no word.
      if (!seen || !/[\p{L}\p{N}]/u.test(el.textContent ?? "")) return [];
      // Scrolled out of its own pane: nobody reads it there.
      for (let pane = el.parentElement; pane; pane = pane.parentElement) {
        if (getComputedStyle(pane).overflowY === "visible") continue;
        const edge = pane.getBoundingClientRect();
        if (top < edge.top - 1 || top + height > edge.bottom + 1) return [];
      }
      // Behind a bar or a card: nobody reads it there.
      const spots = [0.02, 0.5, 0.98].flatMap((x) =>
        [0.1, 0.5, 0.9].map((y) => document.elementFromPoint(left + width * x, top + height * y)),
      );
      if (!spots.every((at) => at && (el.contains(at) || at.contains(el)))) return [];
      return [
        {
          text: el.textContent.trim().slice(0, 24),
          left,
          top,
          width,
          height,
          color: getComputedStyle(el).color,
          // For a failure's text: which one it is.
          at: `${el.tagName} ${el.className}`.slice(0, 60),
        },
      ];
    }),
  );
  // Only the words and their icons: a button keeps its own ground.
  const words = `:is(${selector})`;
  const hide = await page.addStyleTag({
    content: `${words}, ${words} * { color: transparent !important; -webkit-text-fill-color: transparent !important; } ${words} svg { visibility: hidden !important; }`,
  });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  const png = (await page.screenshot()).toString("base64");
  await hide.evaluate((el) => (el as HTMLElement).remove());
  return page.evaluate(
    async ({ png, texts }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      const light = ([r, g, b]: number[]) => {
        const part = (v = 0) =>
          v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
        return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
      };
      const rgb = (color: string) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      };
      return texts.map((t) => {
        const ink = light(rgb(t.color));
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(
          t.left,
          // The line's outermost pixel row holds no ink, but the edge of a small badge.
          t.top + 1,
          Math.max(1, t.width),
          Math.max(1, t.height - 2),
        );
        let worst = 21;
        let where = "";
        for (let i = 0; i < data.length; i += 4) {
          const ground = light([data[i], data[i + 1], data[i + 2]] as number[]);
          const ratio = (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05);
          if (ratio < worst) {
            worst = ratio;
            const spot = i / 4;
            const wide = Math.max(1, Math.trunc(t.width));
            where = `${spot % wide},${Math.floor(spot / wide)} of ${wide}x${Math.trunc(t.height)} at ${Math.round(t.left)},${Math.round(t.top)} is ${data[i]},${data[i + 1]},${data[i + 2]}`;
          }
        }
        return {
          text: t.text,
          ratio: Math.round(worst * 100) / 100,
          at: worst < 4.5 ? `${t.at} ${where}` : "",
        };
      });
    },
    { png, texts },
  );
}

const WORDS =
  ".ph-letter-subject, .ph-letter-body p, .ph-question, .ph-why, .ph-nav-item > span:first-of-type, .ph-search > span, .ph-strip .ph-name, .ph-strip .ph-topic, .ph-strip .ph-when, .ph-group-label, .ph-choice b, .ph-choice-text, .ph-ask-chip, .ph-primary, .ph-ghost, [data-tab-label], #main h1, #main button:not(:has(*))";

/** The measurement itself, on colours whose contrast is known (WCAG 2). */
test("the measurement finds the known answer", async ({ page }) => {
  await page.setContent(`<style>
      body { margin: 0; background: #fff; font: 16px sans-serif; }
      .word { display: block; width: 200px; margin: 20px; padding: 12px; border: 0;
        text-align: left; transition: color 150ms, background 150ms; }
    </style>
    <button class="word" style="color:#767676;background:#fff">good</button>
    <button class="word" style="color:#777777;background:#fff">bad</button>
    <button class="word" style="color:#fff;background:#1d4fd7">ground</button>
    <button class="word" style="color:#fff;background:linear-gradient(90deg,#1d4fd7 14px,#3f78f5 14px)">worst</button>
    <button class="word" style="color:#fff;background:#1d4fd7">icon <svg width="20" height="20"><rect width="20" height="20" fill="#fff"/></svg></button>`);
  const found = await contrasts(page, ".none, .word, .last");
  // Again at once: the same answer.
  expect(await contrasts(page, ".none, .word, .last")).toEqual(found);
  expect(Object.fromEntries(found.map(({ text, ratio }) => [text, ratio]))).toEqual({
    good: 4.54,
    bad: 4.48,
    ground: 6.66,
    worst: 4.03,
    icon: 6.66,
  });
});

for (const [width, height] of [
  [1655, 875],
  [390, 844],
] as const) {
  for (const dark of [false, true]) {
    const look = `${width}-${dark ? "dark" : "light"}`;
    for (const [name, path] of [
      ["home", "/today"],
      ["mail", "/email/e-1?markRead=false"],
    ] as const) {
      for (const glass of [false, true]) {
        test(`${name} ${look} ${glass ? "glass" : "as now"}`, async ({ page }) => {
          await page.setViewportSize({ width, height });
          await open(page, path, { glass, dark });
          await shot(page, `liquid-${name}-${look}-${glass ? "2after" : "1before"}`);
          if (!glass) {
            await expect(page.locator("html")).not.toHaveAttribute("data-liquid");
            return;
          }
          const all = await contrasts(page, WORDS);
          expect(all.length).toBeGreaterThan(0);
          console.log(
            `contrast ${name} ${look}: ${JSON.stringify([...all].sort((a, b) => a.ratio - b.ratio).slice(0, 5))}`,
          );
          expect(all.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
        });
      }
    }
  }
}

test("the bars bend the light behind them where the browser can", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1655, height: 875 });
  await open(page, "/email/e-1?markRead=false");
  const lens = await page
    .locator('[data-float="group"]')
    .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--lg-lens"));
  expect(lens !== "").toBe(browserName === "chromium");
  // What the browser really made of it.
  console.log(
    `glass in ${browserName}: ${await page.locator('[data-float="group"]').evaluate((el) => getComputedStyle(el, "::before").backdropFilter)}`,
  );
  await shot(page, `liquid-strip-${browserName}`);
});

/** Frames drawn while the mail is scrolled. The runner has no graphics card, so
    the two numbers are only to be compared with each other. */
for (const glass of [false, true]) {
  test(`frames while scrolling, ${glass ? "glass" : "as now"}`, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 1655, height: 600 });
    await open(page, "/email/e-1?markRead=false", { glass });
    const { fps, moved } = await page.evaluate(async () => {
      const pane = [...document.querySelectorAll<HTMLElement>("*")]
        .filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowY))
        .sort((a, b) => b.scrollHeight - b.clientHeight - (a.scrollHeight - a.clientHeight))[0];
      if (!pane) return { fps: 0, moved: 0 };
      const start = performance.now();
      let frames = 0;
      let moved = 0;
      while (performance.now() - start < 3_000) {
        pane.scrollTop =
          (Math.sin(frames / 12) + 1) * 0.5 * (pane.scrollHeight - pane.clientHeight);
        moved = Math.max(moved, pane.scrollTop);
        await new Promise(requestAnimationFrame);
        frames += 1;
      }
      return { fps: Math.round((frames * 1000) / (performance.now() - start)), moved };
    });
    console.log(
      `frames ${browserName} ${glass ? "glass" : "as now"}: ${fps}/s, scrolled ${moved}px`,
    );
    expect(moved).toBeGreaterThan(0);
  });
}

test("less glass asked for: solid", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium can be told to ask for it");
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
  });
  await page.setViewportSize({ width: 1655, height: 875 });
  await open(page, "/today");
  await expect(page.locator(".ph-strip")).toHaveCSS("backdrop-filter", "none");
  await shot(page, "liquid-solid-1655");
  const all = await contrasts(page, WORDS);
  expect(all.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
});

/** What floats: how it is opened, and where it stands. */
const FLOATS = {
  menu: {
    path: "/today",
    at: ".ph-menu",
    open: (page: Page) => page.getByTestId("people-account-menu").click(),
  },
  notice: { path: "/email", at: "#klorn-notices > *", open: async () => {} },
  askbar: { path: "/today", at: ".ph-ask", open: async () => {} },
  sheet: {
    path: "/email/e-1?markRead=false",
    at: '[data-overlay] > [role="dialog"]',
    open: (page: Page) =>
      page.getByRole("button", { name: "Forward", exact: true }).first().click(),
  },
  compose: { path: "/email", at: "[data-docked-compose]", open: write },
  dialog: {
    path: "/email",
    at: '[data-overlay] > [role="dialog"]',
    open: async (page: Page) => {
      await write(page);
      await page
        .getByRole("dialog", { name: "New message" })
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
    },
  },
  undo: {
    path: "/email",
    at: '[data-testid="undo-send-toast"] > div',
    open: async (page: Page) => {
      await write(page);
      await page
        .getByRole("dialog", { name: "New message" })
        .getByRole("button", { name: "Send", exact: true })
        .click();
    },
  },
} as const;

async function write(page: Page) {
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  const mail = page.getByRole("dialog", { name: "New message" });
  await mail.getByRole("textbox", { name: "Recipient" }).fill("dana@example.com");
  await mail.getByRole("textbox", { name: "Subject" }).fill("Renewal");
  await mail.getByRole("textbox", { name: "Message" }).fill("Friday works.");
}

/** Every word of its own inside `at`; a switched-off button has no minimum. */
const wordsIn = (at: string) =>
  `${at} :is(p, h1, h2, h3, h4, b, span, a, label, legend, button:not(:disabled)):not(:has(> :not(svg)))`;

/** Browsers differ in whether they were ever asked: here the card that asks stands. */
const neverAsked = (page: Page) =>
  page.addInitScript(() => {
    // A phone's browser has none outside an installed app.
    if (!("Notification" in window)) return;
    Object.defineProperty(Notification, "permission", { get: () => "default" });
  });

/**
 * Behind it only one colour, as bright or as dark as a page can be. Everything
 * else is taken away, also the shade a dialog lays over the page.
 */
async function onlyOver(page: Page, at: string, colour: string) {
  await page.locator(at).evaluateAll((all) => {
    for (const el of all) el.setAttribute("data-over", "");
  });
  return page.addStyleTag({
    content: `
      :has([data-over]) { background: ${colour} !important; }
      body *:not(:has([data-over]), [data-over], [data-over] *) { opacity: 0 !important; }`,
  });
}

for (const [name, float] of Object.entries(FLOATS)) {
  for (const dark of [false, true]) {
    test(`${name} ${dark ? "dark" : "light"}: read over the page, over white and over black`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1655, height: 875 });
      if (name === "notice") await neverAsked(page);
      await open(page, float.path, { dark, lang: "en" });
      await float.open(page);
      await expect(page.locator(float.at).first()).toBeVisible();
      await page.waitForTimeout(600);
      await shot(page, `liquid-${name}-${dark ? "dark" : "light"}`);
      const words = wordsIn(float.at);
      const low: unknown[] = [];
      for (const ground of ["page", "#fff", "#000"]) {
        const style = ground === "page" ? null : await onlyOver(page, float.at, ground);
        const all = await contrasts(page, words);
        expect(all.length).toBeGreaterThan(0);
        const sorted = [...all].sort((a, b) => a.ratio - b.ratio);
        console.log(
          `contrast ${name} ${dark ? "dark" : "light"} over ${ground}, ${all.length} words: ${JSON.stringify(sorted.slice(0, 3))}`,
        );
        low.push(...sorted.filter(({ ratio }) => ratio < 4.5).map((one) => ({ ground, ...one })));
        await style?.evaluate((el) => (el as HTMLElement).remove());
      }
      expect(low).toEqual([]);
    });
  }
}

for (const dark of [false, true]) {
  test(`under the pointer and pressed, ${dark ? "dark" : "light"}`, async ({ page }) => {
    await page.setViewportSize({ width: 1655, height: 875 });
    await open(page, "/today", { dark });
    const low: unknown[] = [];
    let seen = 0;
    const look = async (kind: string) => {
      for (const one of await page.locator(kind).all()) {
        if (!(await one.isVisible()) || !(await one.isEnabled())) continue;
        const box = await one.boundingBox();
        if (!box || box.y + box.height > 875 || box.y < 0) continue;
        await one.evaluate((el) => el.setAttribute("data-now", ""));
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        for (const state of ["hover", "pressed"]) {
          await page.mouse.move(x, y);
          if (state === "pressed") await page.mouse.down();
          await page.waitForTimeout(250);
          const found = await contrasts(
            page,
            "[data-now]:not(:has(> :not(svg))), [data-now] :not(svg, svg *):not(:has(> :not(svg)))",
          );
          seen += found.length;
          low.push(...found.filter(({ ratio }) => ratio < 4.5).map((f) => ({ kind, state, ...f })));
          if (state === "pressed") {
            // Let go beside it, so nothing is clicked.
            await page.mouse.move(2, 870);
            await page.mouse.up();
          }
        }
        await one.evaluate((el) => el.removeAttribute("data-now"));
        // One of each kind is enough.
        break;
      }
    };
    for (const kind of [
      '.ph-nav-item:not([aria-current="page"])',
      '.ph-nav-item[aria-current="page"]',
      ".ph-search",
      ".ph-primary",
      ".ph-ghost",
      ".ph-ask-chip",
    ]) {
      await look(kind);
    }
    // The ready answers are a plan's own; they come without a tap.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await open(page, "/today", { dark, entitled: true });
    await expect(page.locator(".ph-choice").first()).toBeVisible();
    for (const kind of [".ph-choice", ".ph-pill", ".ph-second", ".ph-file"]) await look(kind);
    await page.getByTestId("people-account-menu").click();
    await look(".ph-menu-item");
    console.log(`hover and press ${dark ? "dark" : "light"}: ${seen} words measured`);
    expect(seen).toBeGreaterThan(12);
    expect(low).toEqual([]);
  });
}

for (const less of [false, true]) {
  test(`a press ${less ? "stays still when less motion is asked for" : "gives a little"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: less ? "reduce" : "no-preference" });
    await page.setViewportSize({ width: 1655, height: 875 });
    await open(page, "/today");
    const button = page.locator(".ph-primary").first();
    await button.hover();
    await page.mouse.down();
    await page.waitForTimeout(400);
    const now = await button.evaluate((el) => {
      const { scale, transitionProperty, transitionDuration } = getComputedStyle(el);
      return {
        scale,
        moves: /scale|all/.test(transitionProperty) && !/^0s$/.test(transitionDuration),
      };
    });
    await page.mouse.move(2, 870);
    await page.mouse.up();
    if (less) expect(now.scale).toBe("none");
    else expect(now).toEqual({ scale: "0.97", moves: true });
  });
}

const BARS =
  '[data-float="back"], [data-float="ends"], [data-float="group"], [data-float="bar"], [data-testid="bottom-tabs"]';
const each = (inner: string) =>
  BARS.split(", ")
    .map((bar) => `${bar} ${inner}`)
    .join(", ");
const BAR_WORDS = "[data-word]";
/** Marks what holds words of its own in a bar, also beside an icon. */
const markWords = (page: Page, bars = BARS) =>
  page.locator(bars).evaluateAll((all) => {
    for (const el of all.flatMap((bar) => [...bar.querySelectorAll("*")])) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
      if (own && !el.matches(":disabled")) el.setAttribute("data-word", "");
    }
  });
const SIZES = [
  ["wide", 1655, 875],
  ["laptop", 1280, 720],
  ["phone", 390, 844],
] as const;

for (const [size, width, height] of SIZES) {
  for (const dark of [false, true]) {
    test(`a mail runs behind its bars, ${size} ${dark ? "dark" : "light"}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, "/email/e-1?markRead=false", { dark });
      const main = page.locator("#main, .ph-sheet-in [class*='overflow-y-auto']");
      const scrollTo = (top: number) =>
        main.evaluateAll((all, y) => {
          for (const el of all) if (el.querySelector("[data-float]")) el.scrollTop = y;
        }, top);
      const bars = page.locator(BARS).filter({ visible: true });
      const before = await bars.evaluateAll((all) =>
        all.map((el) => Math.round(el.getBoundingClientRect().top)),
      );
      expect(before.length).toBeGreaterThan(1);
      await markWords(page);
      const low: unknown[] = [];
      for (const top of [0, 137, 260, 411]) {
        await scrollTo(top);
        await page.waitForTimeout(120);
        const all = await contrasts(page, BAR_WORDS);
        expect(all.length).toBeGreaterThan(2);
        const sorted = [...all].sort((a, b) => a.ratio - b.ratio);
        console.log(
          `contrast bars ${size} ${dark ? "dark" : "light"} at ${top}, ${all.length} words: ${JSON.stringify(sorted.slice(0, 3))}`,
        );
        low.push(...sorted.filter(({ ratio }) => ratio < 4.5).map((one) => ({ top, ...one })));
        if (top === 0 || top === 260) {
          await shot(page, `liquid-reader-${size}-${dark ? "dark" : "light"}-${top}`);
        }
      }
      // They stay where they are while the mail moves.
      const after = await bars.evaluateAll((all) =>
        all.map((el) => Math.round(el.getBoundingClientRect().top)),
      );
      expect(after).toEqual(before);
      for (const ground of ["#fff", "#000"]) {
        const style = await onlyOver(page, BARS, ground);
        const all = await contrasts(page, BAR_WORDS);
        expect(all.length).toBeGreaterThan(2);
        const sorted = [...all].sort((a, b) => a.ratio - b.ratio);
        console.log(
          `contrast bars ${size} ${dark ? "dark" : "light"} over ${ground}: ${JSON.stringify(sorted.slice(0, 3))}`,
        );
        low.push(...sorted.filter(({ ratio }) => ratio < 4.5).map((one) => ({ ground, ...one })));
        await style.evaluate((el) => (el as HTMLElement).remove());
      }
      expect(low).toEqual([]);
    });
  }

  test(`the bars of a mail: 44 px, apart from each other, the last line free, ${size}`, async ({
    page,
  }) => {
    await neverAsked(page);
    await page.setViewportSize({ width, height });
    await open(page, "/email/e-1?markRead=false");
    const boxes = (selector: string) =>
      page.locator(selector).evaluateAll((all) =>
        all.flatMap((el) => {
          const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
          return width > 1 && height > 1
            ? [
                {
                  what: el.textContent?.trim().slice(0, 20),
                  left,
                  top,
                  right,
                  bottom,
                  width,
                  height,
                },
              ]
            : [];
        }),
      );
    const small = (await boxes(each(":is(a, button)"))).filter(
      (b) => b.width < 43.5 || b.height < 43.5,
    );
    expect(small).toEqual([]);
    const all = await boxes(`${BARS}, #klorn-notices > *`);
    for (const [i, a] of all.entries()) {
      for (const b of all.slice(i + 1)) {
        const apart =
          a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
        expect(apart, `${JSON.stringify(a)} / ${JSON.stringify(b)}`).toBe(true);
      }
    }
    // The end of the mail comes clear of what stands at the bottom.
    await page
      .getByText("마지막 줄입니다.")
      .last()
      .evaluate((el) => {
        for (let at: Element | null = el; at; at = at.parentElement) {
          // Only what a person can scroll.
          if (/auto|scroll/.test(getComputedStyle(at).overflowY)) at.scrollTop = at.scrollHeight;
        }
        // On a wide page the answer follows the mail: then back up to its last line.
        const { bottom } = el.getBoundingClientRect();
        if (bottom < innerHeight / 2) {
          const pane = [...document.querySelectorAll<HTMLElement>("*")]
            .filter(
              (at) =>
                at.contains(el) &&
                at.scrollTop > 0 &&
                /auto|scroll/.test(getComputedStyle(at).overflowY),
            )
            .at(-1);
          pane?.scrollBy(0, bottom - innerHeight / 2);
        }
      });
    await page.waitForTimeout(150);
    const free = await page
      .getByText("마지막 줄입니다.")
      .last()
      .evaluate((el) => {
        const range = document.createRange();
        const text = [...el.childNodes].at(-1) as Text;
        range.setStart(text, Math.max(0, (text.textContent ?? "").length - 4));
        range.setEnd(text, (text.textContent ?? "").length);
        const box = range.getBoundingClientRect();
        const on = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const free = on === el || el.contains(on);
        // For a failure's text: what lies there.
        const by = free ? "" : `${on?.outerHTML.slice(0, 120)} at ${Math.round(box.top)}`;
        return { inWindow: box.bottom <= innerHeight, by };
      });
    await shot(page, `liquid-end-${size}`);
    expect(free).toEqual({ inWindow: true, by: "" });
  });
}

test("a phone's tab bar: the list runs behind it, its last row and Send stay free", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/email");
  const tabs = page.getByTestId("bottom-tabs");
  const bar = await tabs.boundingBox();
  if (!bar) throw new Error("no tab bar");
  expect(bar.x).toBeGreaterThanOrEqual(8);
  expect(bar.y + bar.height).toBeLessThanOrEqual(840);
  await page.locator("#main").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const last = await page.locator("#main a").last().boundingBox();
  if (!last) throw new Error("no row");
  expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
  await shot(page, "liquid-list-phone");

  // A page left while it still loads reports the cut requests as errors.
  // The end of the list asks for the pages of its rows, long after the first quiet.
  await page.waitForTimeout(1_500);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await open(page, "/today", { entitled: true });
  await page.locator(".ph-choice").first().click();
  const send = page.locator(".ph-send .ph-primary").first();
  await expect(send).toBeVisible();
  await page.waitForTimeout(400);
  const box = await send.boundingBox();
  if (!box) throw new Error("no Send");
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
  await shot(page, "liquid-send-phone");
});

test("Home's ground reaches the right edge", async ({ page }) => {
  await page.setViewportSize({ width: 1655, height: 875 });
  await open(page, "/today");
  const grounds = await page.evaluate(() => {
    const main = document.querySelector("#main") as HTMLElement;
    const two = document.querySelector(".ph-two") as HTMLElement;
    return [getComputedStyle(main).backgroundImage, getComputedStyle(two).backgroundImage];
  });
  expect(grounds[0]).toContain("radial-gradient");
  expect(grounds[1]).toBe("none");
});

/** The largest change of colour from one row to the next in a one pixel wide column. */
async function hardestStep(page: Page, x: number, from: number, to: number) {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, x, from, to }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(x, from, 1, to - from);
      let step = 0;
      let at = from;
      for (let i = 4; i < data.length; i += 4) {
        const change = Math.max(...[0, 1, 2].map((c) => Math.abs(data[i + c] - data[i + c - 4])));
        if (change > step) [step, at] = [change, from + i / 4];
      }
      return { step, at };
    },
    { png, x, from, to },
  );
}

const OFFER = "#klorn-notices [data-standing]";
for (const [width, height] of [
  [1440, 900],
  [1920, 1080],
] as const) {
  for (const card of [true, false]) {
    test(`the ground reaches the bottom edge, ${width}x${height}, ${card ? "a notice stands" : "no notice"}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      // Browsers differ in what stands there when nobody was asked.
      await page.addInitScript(
        (permission) =>
          Object.defineProperty(Notification, "permission", { get: () => permission }),
        card ? "default" : "denied",
      );
      await open(page, "/settings/profile");
      await expect(page.locator(OFFER)).toHaveCount(card ? 1 : 0);
      // Beside the sheet, and on it where nothing but its ground is drawn.
      // (The arc of light crosses the upper half beside it.)
      for (const [x, from] of [
        [10, height / 2],
        [width - 34, 130],
      ] as const) {
        const { step, at } = await hardestStep(page, x, from, height);
        expect.soft(step, `at ${x},${at}`).toBeLessThanOrEqual(3);
      }
    });
  }
}

/**
 * The page is paper and runs to the window's edge, sharp; glass only floats over
 * it, and what lies under it can always be scrolled clear. `pane` is what scrolls.
 */
const RUNS_ON = [
  ["Settings", "/settings/profile", "#main", null],
  ["Settings, long", "/settings/accounts", "#main", null],
  ["Mail", "/email", "[data-mail-scroll]", null],
  ["an open mail", "/email/e-1?markRead=false", "[data-reader-scroll]", null],
  ["the list beside a mail", "/email/e-1?markRead=false", "[data-mail-scroll]", null],
  ["the hours", "/calendar", ".ph-cal-grid", null],
  ["the month", "/calendar", "[data-cal-scroll]", "월"],
  ["the year", "/calendar", "[data-cal-scroll]", "연도"],
  ["the schedule", "/calendar", "[data-cal-scroll]", "일정"],
  ["approvals", "/assistant/approvals", "#main", null],
  ["Home", "/today", "#main", null],
] as const;

for (const [size, width, height] of [
  ["1366x768", 1366, 768],
  ["1920x1080", 1920, 1080],
  ["phone", 390, 844],
] as const) {
  for (const [name, path, pane, view] of RUNS_ON) {
    // Beside each other only on a computer.
    if (size === "phone" && (/list beside/.test(name) || path === "/calendar")) continue;
    for (const dark of [false, true]) {
      test(`under a notice the page runs on and scrolls clear: ${name}, ${size}, ${dark ? "dark" : "light"}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        await neverAsked(page);
        // On Home and on a phone the offer lies in the page; a newer version floats.
        await page.route("**/build-mark.json*", (route) =>
          route.fulfill({ json: { build: "feedfacefeedface" } }),
        );
        await open(page, path, { dark });
        const card = page.locator("#klorn-notices > *").filter({ visible: true });
        await expect(card.first()).toBeVisible();
        if (view) await page.getByRole("radio", { name: view, exact: true }).click();
        // On a phone all pages scroll in #main.
        const scroller = page.locator(size === "phone" ? "#main" : pane).first();
        await expect(scroller).toBeVisible();
        await page.waitForTimeout(400);
        const at = `run-${name.replace(/\W+/g, "-")}-${size}-${dark ? "dark" : "light"}`;
        await shot(page, `${at}-1top`);

        const edge = await scroller.evaluate((el) => {
          const soft: string[] = [];
          for (let up: Element | null = el; up; up = up.parentElement) {
            const { maskImage, filter } = getComputedStyle(up);
            if (maskImage !== "none" || filter !== "none") soft.push(up.className || up.tagName);
          }
          const rest = innerHeight - el.getBoundingClientRect().bottom;
          const main = document.querySelector("#main") as HTMLElement;
          return { soft, rest, below: main.scrollHeight - main.clientHeight };
        });
        expect(edge.soft, "nothing fades").toEqual([]);
        // A low window: the calendar keeps its least height, and the page scrolls.
        if (edge.below <= 1)
          expect(Math.abs(edge.rest), "to the window's edge").toBeLessThanOrEqual(1);

        await scroller.evaluate((el) => {
          el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
        });
        await page.waitForTimeout(200);
        await shot(page, `${at}-2middle`);
        const toEnd = () =>
          scroller.evaluate((el) => {
            const main = document.querySelector("#main") as HTMLElement;
            main.scrollTop = main.scrollHeight;
            el.scrollTop = el.scrollHeight;
          });
        await toEnd();
        await page.waitForTimeout(200);
        await shot(page, `${at}-3end`);

        const top = Math.min(
          ...(await card.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top))),
        );
        const last = await scroller.evaluate((el) => {
          let low = { bottom: 0, text: "" };
          const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const note = (box: DOMRect, text: string) => {
            if (box.width > 1 && box.height > 1 && box.bottom > low.bottom)
              low = { bottom: box.bottom, text };
          };
          for (let node = words.nextNode(); node; node = words.nextNode()) {
            const text = node.textContent?.trim();
            const parent = node.parentElement;
            // A phone's own bar floats as the notice does.
            if (!text || !parent || parent.closest("[data-float], .sr-only, [role=dialog]"))
              continue;
            if (!parent.checkVisibility({ visibilityProperty: true })) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const box of range.getClientRects()) note(box, text);
          }
          for (const button of el.querySelectorAll("button, a[href], input, textarea")) {
            if (button.closest("[data-float], .sr-only, [role=dialog]")) continue;
            if (button.checkVisibility({ visibilityProperty: true }))
              note(button.getBoundingClientRect(), button.textContent ?? "");
          }
          return low;
        });
        expect(last.bottom, `the end: ${last.text}`).toBeLessThanOrEqual(top - 16);

        // By keyboard: none comes to rest under a notice.
        await page.keyboard.press("Tab");
        const hidden = await scroller.evaluate((el) => {
          const out: string[] = [];
          const cards = [...document.querySelectorAll("#klorn-notices > *")]
            .map((card) => card.getBoundingClientRect())
            .filter((box) => box.height > 0);
          const all = [
            ...el.querySelectorAll<HTMLElement>(
              "button:enabled, a[href], input:enabled, textarea:enabled",
            ),
          ].filter(
            (one) =>
              one.checkVisibility({ visibilityProperty: true }) &&
              !one.closest("[data-float], .sr-only, [role=dialog]"),
          );
          document.querySelector("#main")?.scrollTo(0, 0);
          el.scrollTo(0, 0);
          for (const one of all) {
            one.focus();
            const box = one.getBoundingClientRect();
            for (const card of cards) {
              if (box.left < card.right && box.right > card.left && box.bottom > card.top)
                out.push(`${one.textContent?.trim() || one.getAttribute("aria-label")}`);
            }
          }
          return out;
        });
        expect(hidden, "focus under a notice").toEqual([]);
      });
    }
  }
}

/** A newer version stands at the bottom of Home; `box` in the window. */
async function homeUnderNotice(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await neverAsked(page);
  await page.route("**/build-mark.json*", (route) =>
    route.fulfill({ json: { build: "feedfacefeedface" } }),
  );
  await open(page, "/today");
  const card = page.locator("[data-update-card]");
  await expect(card).toBeVisible();
  const box = async (at: Locator) => {
    const found = await at.boundingBox();
    if (!found) throw new Error("not drawn");
    return { ...found, bottom: found.y + found.height, right: found.x + found.width };
  };
  return { card, box };
}

for (const [width, height] of [
  [1366, 768],
  [1920, 1080],
] as const) {
  test(`under a notice: a conversation on Home ends above it, ${width}x${height}`, async ({
    page,
  }) => {
    const { card, box } = await homeUnderNotice(page, width, height);
    const lines = Array.from({ length: 40 }, (_, i) => `${i + 1}번째 줄입니다.`);
    const said: Record<string, unknown>[] = [];
    await page.route(/\/api\/chat\//, (route) => {
      const { pathname } = new URL(route.request().url());
      const post = route.request().method() === "POST";
      const json = (body: unknown) => route.fulfill({ json: body });
      if (pathname.endsWith("/features")) {
        return json({ panelV2: true, steps: false, sources: true, draftEdit: true });
      }
      if (pathname.endsWith("/conversations"))
        return json(post ? { id: "c-1" } : { conversations: [] });
      if (pathname.endsWith("/pending-actions")) return json({ actions: [] });
      if (!post) return json({ messages: said, turnInFlight: false });
      const createdAt = new Date().toISOString();
      const content = lines.join("\n\n");
      said.push(
        { id: "m-1", role: "USER", content: route.request().postDataJSON().text, createdAt },
        { id: "m-2", role: "ASSISTANT", content, metadata: null, createdAt },
      );
      return json({ reply: content });
    });
    // WebKit reports what a reload cuts off.
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect(card).toBeVisible();
    await page.locator(".ph-ask-input").fill("줄마다 알려줘");
    await page.locator(".ph-ask-input").press("Enter");
    const talk = page.getByTestId("people-talk");
    await expect(talk.getByText("40번째 줄입니다.")).toBeAttached();
    // The column that scrolls, and the mail beside it, run on to the window's edge.
    const column = page.locator(".ph-answer");
    for (const side of [column, page.locator(".ph-letter")]) {
      expect(Math.abs((await box(side)).bottom - height)).toBeLessThanOrEqual(1);
      expect(await side.evaluate((el) => getComputedStyle(el).maskImage)).toBe("none");
    }
    const free = (await box(card)).y - 16;
    const ask = page.locator(".ph-ask");
    expect((await box(ask)).bottom).toBeLessThanOrEqual(free);
    await column.evaluate((el) => {
      el.scrollTop = el.scrollHeight / 2;
    });
    await shot(page, `run-talk-${width}-2middle`);
    expect((await box(ask)).bottom).toBeLessThanOrEqual(free);
    await column.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await shot(page, `run-talk-${width}-3end`);
    const asked = await box(ask);
    expect(asked.bottom).toBeLessThanOrEqual(free);
    expect((await box(talk.getByText("40번째 줄입니다."))).bottom).toBeLessThanOrEqual(asked.y);
  });
}

for (const [size, width, height] of [
  ["1366x768", 1366, 768],
  ["1920x1080", 1920, 1080],
  ["phone", 390, 844],
] as const) {
  test(`under a notice: Send on Home stays free, ${size}`, async ({ page }) => {
    const { card, box } = await homeUnderNotice(page, width, height);
    await page.getByRole("button", { name: "직접 쓰기" }).click();
    await page.locator(".ph-send-box").fill("네, 45일로 바꾸는 데 동의합니다.");
    const send = page.locator(".ph-send > .ph-actions");
    await expect(send).toBeVisible();
    await page.waitForTimeout(400);
    // From here on it is the keyboard that moves.
    await page.keyboard.press("Tab");
    for (const place of [0, 0.5, 1]) {
      await page.locator("#main").evaluate((main, part) => {
        main.scrollTop = (main.scrollHeight - main.clientHeight) * part;
      }, place);
      await page.waitForTimeout(150);
      await shot(page, `run-send-${size}-${place * 2 + 1}`);
      const notice = await box(card);
      for (const button of await send.getByRole("button").all()) {
        // A phone has one column: at its end, with the mail read, Send has gone by
        // under the notice at the top. Coming back to it brings it clear.
        if (size === "phone" && place === 1) {
          // The key above may have come to it already, and that would be no coming back.
          await button.blur();
          await button.focus();
        }
        const one = await box(button);
        const under =
          one.x < notice.right &&
          one.right > notice.x &&
          one.y < notice.bottom &&
          one.bottom > notice.y;
        expect(under, `${await button.textContent()} at ${place}`).toBe(false);
        expect(one.y).toBeGreaterThanOrEqual(0);
        expect(one.bottom).toBeLessThanOrEqual(height);
      }
    }
    await send.getByRole("button", { name: "답장 보내기" }).click({ trial: true });
  });
}

test("while somebody writes on a phone the notice stands at the top and takes no room below, phone", async ({
  page,
}) => {
  const { card, box } = await homeUnderNotice(page, 390, 844);
  await page.getByRole("button", { name: "직접 쓰기" }).click();
  const field = page.locator(".ph-send-box");
  await field.fill("첫 줄입니다.\n둘째 줄입니다.\n셋째 줄입니다.\n지금 쓰는 줄입니다.");
  await page.waitForTimeout(400);
  await shot(page, "run-write-phone-1");
  const notice = await box(card);
  expect(notice.y).toBeLessThan(60);
  // Only the tab bar's own room is left at the end.
  const main = page.locator("#main");
  expect(await main.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBottom))).toBe(
    78,
  );
  const tabs = await box(page.getByTestId("bottom-tabs"));
  const send = page.getByRole("button", { name: "답장 보내기" });
  for (const one of [field, send]) {
    const at = await box(one);
    expect(at.y).toBeGreaterThanOrEqual(notice.bottom);
    expect(at.bottom).toBeLessThanOrEqual(tabs.y);
  }
  await send.click({ trial: true });
  await main.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await shot(page, "run-write-phone-3end");
});

/** An open mail with its reply field, and both notices standing. */
async function replyUnderNotices(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await neverAsked(page);
  await page.route("**/build-mark.json*", (route) =>
    route.fulfill({ json: { build: "feedfacefeedface" } }),
  );
  await open(page, "/email/e-1?markRead=false");
  await expect(page.locator("[data-update-card]")).toBeVisible();
  await expect(page.locator(OFFER)).toBeVisible();
  const field = page.getByRole("textbox", { name: "답장 본문" });
  await expect(field).toBeVisible();
  const cards = page.locator("#klorn-notices > *").filter({ visible: true });
  const cardTop = async () =>
    Math.min(
      ...(await cards.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top))),
    );
  /** A line of the field in the window, the caret's own if none is named; none here wraps. */
  const line = (which?: number) =>
    field.evaluate((el, named) => {
      const text = el as HTMLTextAreaElement;
      const style = getComputedStyle(text);
      const n = named ?? text.value.slice(0, text.selectionStart).split("\n").length;
      const each = Number.parseFloat(style.lineHeight);
      const box = text.getBoundingClientRect();
      const top =
        box.top +
        text.clientTop +
        Number.parseFloat(style.paddingTop) -
        text.scrollTop +
        (n - 1) * each;
      const bar = document.querySelector('[data-reader-scroll] [data-float="row"]') as HTMLElement;
      return { top, bottom: top + each, right: box.right, bar: bar.getBoundingClientRect().bottom };
    }, which);
  const pull = (px: number) =>
    field.evaluate((el, high) => {
      el.style.height = `${high}px`;
    }, px);
  return { field, cardTop, line, pull };
}

for (const [width, height, lines] of [
  [1366, 768, 25],
  [1920, 1080, 45],
] as const) {
  // As it is, and pulled taller by its corner than the room above the notices.
  for (const tall of [false, true]) {
    test(`under a notice: the line being written in a reply stays free, ${width}x${height}, ${tall ? "tall" : "as it is"}`, async ({
      page,
    }) => {
      const { field, cardTop, line, pull } = await replyUnderNotices(page, width, height);
      if (tall) await pull(height);
      const free = async (when: string, which?: number) => {
        await page.waitForTimeout(60);
        const at = await line(which);
        expect(at.bottom, `${when}: above the notices`).toBeLessThanOrEqual(await cardTop());
        expect(at.top, `${when}: below the bar`).toBeGreaterThanOrEqual(at.bar);
      };
      await field.focus();
      await free("arriving", 1);
      await shot(page, `run-reply-${width}-${tall ? "tall" : "plain"}-1`);
      await field.fill("");
      for (let i = 1; i <= lines; i++) {
        if (i > 1) await page.keyboard.press("Enter");
        await page.keyboard.type(`${i}`);
        await free(`line ${i}`);
      }
      await shot(page, `run-reply-${width}-${tall ? "tall" : "plain"}-end`);
      for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowUp");
      await page.keyboard.type("가");
      await free("a line in the middle");
    });
  }
}

for (const touch of [false, true]) {
  test.describe(touch ? "by touch" : "by mouse", () => {
    test.use({ hasTouch: touch });
    test(`under a notice: a press into a long reply moves nothing, 1366x768, ${touch ? "touch" : "mouse"}`, async ({
      page,
    }) => {
      const { field, cardTop, line, pull } = await replyUnderNotices(page, 1366, 768);
      await pull(500);
      const words = Array.from({ length: 18 }, (_, i) => `${i + 1}번째 줄`);
      await field.fill(words.join("\n"));
      const pane = page.locator("[data-reader-scroll]");
      const card = await cardTop();
      // Its first five lines in sight, the others under the notices.
      await field.evaluate((el, to) => {
        el.blur();
        el.scrollTop = 0;
        const by = el.closest("[data-reader-scroll]") as HTMLElement;
        by.scrollTop += el.getBoundingClientRect().top - to;
      }, card - 130);
      const before = await pane.evaluate((el) => el.scrollTop);
      const third = await line(3);
      expect(third.bottom).toBeLessThan(card);
      // Behind the line's last word, where the caret goes to its end.
      const x = third.right - 60;
      const y = (third.top + third.bottom) / 2;
      if (touch) await page.touchscreen.tap(x, y);
      else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.waitForTimeout(80);
        await page.mouse.move(x, y + 2);
        await page.mouse.up();
      }
      await page.waitForTimeout(200);
      await expect(field).toBeFocused();
      expect(await pane.evaluate((el) => el.scrollTop)).toBe(before);
      const end = words.slice(0, 3).join("\n").length;
      expect(
        await field.evaluate((el) => {
          const { selectionStart, selectionEnd } = el as HTMLTextAreaElement;
          return [selectionStart, selectionEnd];
        }),
      ).toEqual([end, end]);
      await page.keyboard.type("x");
      const written = [...words];
      written[2] += "x";
      await expect(field).toHaveValue(written.join("\n"));
    });
  });
}

test("under a notice: a menu over the end of the list is whole, and the list keeps its place, 1280x720", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await neverAsked(page);
  await open(page, "/email");
  await expect(page.locator(OFFER)).toBeVisible();
  const scroller = page.locator("[data-mail-scroll]");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const top = await scroller.evaluate((el) => el.scrollTop);
  await page.locator("[data-triage-row]").nth(-2).click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(top);
  // By keyboard through it: the list behind keeps its place.
  const items = await page.getByRole("menu").getByRole("menuitem").count();
  expect(items).toBeGreaterThan(1);
  for (let i = 0; i <= items; i++) {
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menu")).toBeVisible();
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(top);
  }
  await shot(page, "liquid-notice-menu");
});

for (const [width, height] of [
  [1280, 720],
  [1366, 768],
  [1280, 800],
] as const) {
  test(`Home with an offer on top: Ask stays in the window, ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await neverAsked(page);
    await open(page, "/today");
    await expect(page.locator("#main > .push-ask")).toBeVisible();
    const box = async (at: string) => {
      const found = await page.locator(at).boundingBox();
      if (!found) throw new Error(`${at} is not drawn`);
      return { top: found.y, bottom: found.y + found.height };
    };
    const ask = await box(".ph-ask");
    expect(ask.bottom).toBeLessThanOrEqual(height - 8);
    expect((await box(".ph-answer-main")).top).toBeLessThan(ask.top);
    await shot(page, `liquid-home-offer-${width}x${height}`);
    // A reply is written there: the bar waits under it, over none of it.
    await page.getByRole("button", { name: "직접 쓰기" }).click();
    await expect(page.locator(".ph-send")).toBeVisible();
    // Both in one look: the field grows a moment after it opens, and moves both.
    const [bar, send] = await page.locator(":is(.ph-ask, .ph-send)").evaluateAll((all) =>
      [".ph-ask", ".ph-send"].map((at) =>
        all
          .find((el) => el.matches(at))
          ?.getBoundingClientRect()
          .toJSON(),
      ),
    );
    expect(bar.top).toBeGreaterThanOrEqual(send.bottom);
  });
}

for (const [size, width] of [
  ["phone", 390],
  ["tablet", 820],
] as const) {
  test(`Settings: a short word on a button stays on one line, ${size}`, async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width, height: 900 });
    await open(page, "/settings/data");
    for (const section of [
      "data",
      "accounts",
      "lanes",
      "assistant",
      "notifications",
      "team",
      "integrations",
      "appearance",
      "profile",
      "app",
      "plan",
    ]) {
      await page.goto(`/settings/${section}`);
      await expect(page.locator("#main h1").first()).toBeVisible();
      await page.waitForTimeout(500);
      const broken = await page.locator("#main").evaluate((main) => {
        const out: string[] = [];
        for (const button of main.querySelectorAll("button, [role=button], [role=tab]")) {
          const words = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
          for (let node = words.nextNode(); node; node = words.nextNode()) {
            const text = node.textContent?.trim() ?? "";
            if (!text || text.length > 12) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const lines = [...range.getClientRects()].filter((r) => r.width > 0);
            if (new Set(lines.map((r) => Math.round(r.top))).size > 1) out.push(text);
          }
        }
        return out;
      });
      expect.soft(broken, section).toEqual([]);
      await shot(page, `liquid-settings-${section}-${width}`);
    }
  });
}

const HEAD = '[data-float="head"]';
for (const [size, width, height, path] of [
  ["table", 1655, 875, "/email"],
  ["column", 1280, 720, "/email/e-1?markRead=false"],
  ["phone", 390, 844, "/email"],
] as const) {
  for (const dark of [false, true]) {
    test(`the list runs behind its head, ${size} ${dark ? "dark" : "light"}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, path, { dark });
      const head = page.locator(HEAD).filter({ visible: true });
      await expect(head).toHaveCount(1);
      const low: unknown[] = [];
      const measure = async (ground: string) => {
        await markWords(page, HEAD);
        const all = await contrasts(page, BAR_WORDS);
        // Drawn together it has the title alone, the rest are signs.
        const one = (await head.getAttribute("data-low")) !== null;
        expect(all.length).toBeGreaterThan(one ? 0 : 3);
        const sorted = [...all].sort((a, b) => a.ratio - b.ratio);
        console.log(
          `contrast head ${size} ${dark ? "dark" : "light"} over ${ground}, ${all.length} words: ${JSON.stringify(sorted.slice(0, 3))}`,
        );
        low.push(...sorted.filter(({ ratio }) => ratio < 4.5).map((one) => ({ ground, ...one })));
      };
      let stays = 0;
      const scrollTo = (top: number) =>
        head.evaluate((el, y) => {
          for (let at: Element | null = el; at; at = at.parentElement) {
            if (/auto|scroll/.test(getComputedStyle(at).overflowY)) at.scrollTop = y;
          }
        }, top);
      for (const top of [0, 93, 320, 460]) {
        const row = page.locator("[data-triage-row]").nth(8);
        const y = () => row.evaluate((el) => el.getBoundingClientRect().top);
        const [from, was] = [
          await y(),
          await head.evaluate((el) => el.getBoundingClientRect().top),
        ];
        const went =
          top -
          (await head.evaluate(
            (el) => (el.closest("[data-mail-scroll]") ?? el.closest("#main"))?.scrollTop ?? 0,
          ));
        await scrollTo(top);
        // The rows move by what was scrolled and by nothing else.
        await page.waitForTimeout(250);
        expect(Math.abs(from - (await y()) - went)).toBeLessThanOrEqual(1);
        // The whole head goes with them.
        if (size !== "table" && top === 93) {
          const now = await head.evaluate((el) => el.getBoundingClientRect().top);
          expect(Math.abs(was - now - went)).toBeLessThanOrEqual(1);
        }
        await page.waitForTimeout(120);
        const at = await head.evaluate((el) => {
          const { top, height } = el.getBoundingClientRect();
          const pane = (el.closest("[data-mail-scroll]") ?? el.closest("#main")) as HTMLElement;
          return {
            from: Math.round(top - pane.getBoundingClientRect().top),
            height,
            y: pane.scrollTop,
          };
        });
        expect(at.y).toBe(top);
        if (top === 320) stays = at.from;
        if (top > 320) expect(at.from).toBe(stays);
        if (size !== "table" && top === 0) expect(at.height).toBeGreaterThan(120);
        if (size !== "table" && top >= 320) expect(at.height).toBeLessThanOrEqual(58);
        await measure(`rows at ${top}`);
        if (top !== 460) {
          await shot(page, `liquid-head-${size}-${dark ? "dark" : "light"}-${top}`);
        }
      }
      // The next row by keyboard comes clear of the head.
      await page.keyboard.press("Shift");
      const free = await page.locator("[data-triage-row] a").evaluateAll(async (all, selector) => {
        const row = all[2] as HTMLElement;
        row.focus();
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        const head = document.querySelector(selector) as HTMLElement;
        return row.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
      }, HEAD);
      expect(free).toBeGreaterThanOrEqual(-1);
      for (const [ground, top] of [
        ["#fff", 460],
        ["#000", 460],
        ["#fff", 0],
        ["#000", 0],
      ] as const) {
        await scrollTo(top);
        await page.waitForTimeout(250);
        const style = await onlyOver(page, HEAD, ground);
        await measure(`${ground} at ${top}`);
        await style.evaluate((el) => (el as HTMLElement).remove());
      }
      expect(low).toEqual([]);
      if (size !== "table") {
        await scrollTo(460);
        await expect(head).toHaveAttribute("data-low", "");
        const signs = await head.locator("button").evaluateAll((all) =>
          all
            .map((el) => el.getBoundingClientRect())
            .filter(({ width }) => width > 0)
            .map(({ width, height }) => Math.min(width, height)),
        );
        expect(signs).toHaveLength(3);
        expect(Math.min(...signs)).toBeGreaterThanOrEqual(43.5);
        // The sign opens the whole head with the field ready; leaving it closes it.
        const place = () =>
          page
            .locator("[data-triage-row]")
            .nth(12)
            .evaluate((el) => el.getBoundingClientRect().top);
        const before = await place();
        await head.locator("[data-when-low] button").click();
        await expect(head).not.toHaveAttribute("data-low");
        await expect(head.locator("input").first()).toBeFocused();
        expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
        await head.locator("input").first().blur();
        await expect(head).toHaveAttribute("data-low", "");
        // The keyboard brings it back too.
        await head.locator("[data-when-low] button").focus();
        await page.keyboard.press("Tab");
        await expect(head).not.toHaveAttribute("data-low");
      }
      if (!dark) {
        const small = await page
          .locator(`${HEAD} [data-new]`)
          .filter({ visible: true })
          .evaluateAll(
            (all) =>
              all.filter((el) => {
                const { width, height } = el.getBoundingClientRect();
                return width < 43.5 || height < 43.5;
              }).length,
          );
        expect(small).toBe(0);
      }
    });
  }
}

const PAGES = {
  calendar: { path: "/calendar", words: "#main :is(h1, h2, h3, p, span, button, a, label)" },
  settings: {
    path: "/settings/profile",
    words: "#main :is(h1, h2, h3, p, span, button, a, label)",
  },
} as const;
for (const [name, { path, words }] of Object.entries(PAGES)) {
  for (const [size, width, height] of [
    ["wide", 1655, 875],
    ["phone", 390, 844],
  ] as const) {
    for (const dark of [false, true]) {
      test(`${name} on glass, ${size} ${dark ? "dark" : "light"}`, async ({ page }) => {
        // Between two events: at 10:15 the line for "now" runs through the first one's words.
        await page.clock.setFixedTime(new Date(new Date().setHours(12, 30, 0, 0)));
        await page.setViewportSize({ width, height });
        await open(page, path, { dark });
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(400);
        await shot(page, `liquid-${name}-${size}-${dark ? "dark" : "light"}`);
        const all = await contrasts(
          page,
          words.replace(
            /:is\((.*)\)$/,
            ":is($1):not(:has(> :not(svg)), :disabled, [aria-hidden=true], .sr-only)",
          ),
        );
        const sorted = [...all].sort((a, b) => a.ratio - b.ratio);
        console.log(
          `contrast ${name} ${size} ${dark ? "dark" : "light"}, ${all.length} words: ${JSON.stringify(sorted.slice(0, 6))}`,
        );
        expect(all.length).toBeGreaterThan(5);
        expect(sorted.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
      });
    }
  }
}
