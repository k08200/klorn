import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  listMail,
  mailbox,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/** Liquid glass (LIQUID_GLASS, app/liquid.css): looks only, off by default. */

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

async function open(
  page: Page,
  path: string,
  { glass = true, dark = false, lang = "ko" as "ko" | "en" } = {},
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
    body: BODY,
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
    liquidGlass: glass,
    webForward: true,
  };
  const box = mailbox(
    PEOPLE.map(([id, , title]) => listMail(id, title)),
    (call) => {
      if (call.path === "/api/auth/me") return { body: { user: me } };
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
      if (!seen || !el.textContent?.trim()) return [];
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
    // Without the fades, or the words are still there when the picture is taken.
    content: `*, *::before, *::after { transition: none !important; animation: none !important; } ${words}, ${words} * { color: transparent !important; } ${words} svg { visibility: hidden !important; }`,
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
          t.top,
          Math.max(1, t.width),
          Math.max(1, t.height),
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
  await open(page, "/today");
  const lens = await page
    .locator(".ph-strip")
    .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--lg-lens"));
  expect(lens !== "").toBe(browserName === "chromium");
  // What the browser really made of it.
  console.log(
    `glass in ${browserName}: ${await page.locator(".ph-strip").evaluate((el) => getComputedStyle(el).backdropFilter)}`,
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
  notice: { path: "/today", at: "#klorn-notices > *", open: async () => {} },
  askbar: { path: "/today", at: ".ph-ask", open: async () => {} },
  sheet: {
    path: "/email/e-1?markRead=false",
    at: '[data-overlay] > [role="dialog"]',
    open: (page: Page) =>
      page.getByRole("button", { name: "Forward", exact: true }).first().click(),
  },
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

/**
 * Behind it only one colour, as bright or as dark as a page can be. Everything
 * else is taken away, also the shade a dialog lays over the page.
 */
async function onlyOver(page: Page, at: string, colour: string) {
  return page.addStyleTag({
    content: `
      :has(${at}) { background: ${colour} !important; }
      body *:not(:has(${at})):not(${at}):not(${at} *) { opacity: 0 !important; }`,
  });
}

for (const [name, float] of Object.entries(FLOATS)) {
  for (const dark of [false, true]) {
    test(`${name} ${dark ? "dark" : "light"}: read over the page, over white and over black`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1655, height: 875 });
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
    await page.locator(".ph-primary").first().click();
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
