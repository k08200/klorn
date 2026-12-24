import {
  DESKTOP,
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
  type Theme,
  test,
} from "./support/mail-cleanup";

/**
 * Auto-delete (MAIL_AUTO_TIDY_ENABLED), every API call mocked: the question about
 * one sender in Mail, the line on Home, and Settings with its switches, senders
 * and restore. Nothing shows while /me does not open it.
 *
 * Runs locally with Chromium; CI runs it only once the web e2e workflow exists.
 */

const QUESTION = {
  id: "s-1",
  address: "research@bank.example",
  name: "Bank Research",
  topic: "finance",
  count: 22,
  subjects: ["Healthcare: the next year", "AI and chips"],
};

/** What Home and Settings read besides auto-delete. */
const REST: Record<string, unknown> = {
  "/api/email/rules/pins": { pins: [] },
  "/api/email/senders/blocks": { success: true, data: { blocks: [] } },
  "/api/email/accounts/health": { accounts: [] },
  "/api/inbox/customer-replies": { replies: [], gmailCheckIncomplete: false, nextCursor: null },
  "/api/calendar": { events: [] },
  "/api/commitments": { commitments: [] },
  "/api/today/needs-you": { needsYouCount: 0, items: [] },
  "/api/briefing/status": {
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
      timezone: "UTC",
      reason: "no_config",
    },
  },
};

function tidy(on = true, stopped = false) {
  const state = {
    settings: { promotions: true, codes: false },
    stoppedAt: null as string | null,
    questions: [QUESTION] as unknown[],
    senders: [
      {
        id: "s-2",
        address: "deals@shop.example",
        name: "Shop",
        topic: "shopping",
        action: "DELETE",
      },
    ],
    moved: [
      {
        batchId: "b-1",
        movedAt: new Date(Date.now() - 3_600_000).toISOString(),
        reason: "promotion",
        name: "Shop",
        address: "deals@shop.example",
        subject: "Winter sale: 40% off everything",
        restored: false,
      },
    ],
    movedLastDay: 7,
  };
  if (stopped) {
    state.settings.promotions = false;
    state.stoppedAt = new Date().toISOString();
    state.questions = [];
    state.movedLastDay = 0;
  }
  const box = mailbox([listMail("e-1", "Hello")]);
  const handler: Handler = (call) => {
    if (call.path === "/api/auth/me") {
      return {
        body: { user: { ...signedInUser(FLAGS_ON), ...(on ? { mailAutoTidy: true } : {}) } },
      };
    }
    if (call.method === "GET" && call.path in REST) return { body: REST[call.path] };
    if (!call.path.startsWith("/api/email/tidy")) return box.handler(call);
    if (call.path.endsWith("/settings")) {
      Object.assign(state.settings, call.body);
      state.stoppedAt = null;
    }
    if (call.path.includes("/senders/")) state.questions = [];
    if (call.path.endsWith("/restore")) {
      state.moved[0].restored = true;
      return { body: { success: true, data: { keptSender: true, stopped: false } } };
    }
    return { body: { success: true, data: state } };
  };
  return handler;
}

const ASK: Record<Lang, string> = {
  en: "Auto-delete mail from Bank Research?",
  ko: "Bank Research 메일을 자동 삭제하시겠습니까?",
  zh: "要自动删除 Bank Research 的邮件吗？",
};

test("off: no question, no panel, no call", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const api = await signIn(page, { flags: FLAGS_ON, handler: tidy(false) });
  await page.goto("/settings/lanes");
  await expect(page.getByRole("heading", { name: "Blocked senders" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Auto-delete" })).toHaveCount(0);
  expect(api.calls.filter((call) => call.path.startsWith("/api/email/tidy"))).toEqual([]);
});

for (const lang of ["en", "ko", "zh"] as const) {
  for (const [size, viewport] of [
    ["desktop", DESKTOP],
    ["phone", PHONE],
  ] as const) {
    const theme: Theme = size === "phone" ? "dark" : "light";
    test(`the question in Mail: ${lang}, ${size}, ${theme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      const api = await signIn(page, { flags: FLAGS_ON, lang, theme, handler: tidy() });
      await page.goto("/email");
      const card = page.locator("section").filter({ hasText: ASK[lang] }).last();
      await expect(card).toBeVisible();
      await expectTargets(card);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
      expect((await lowestContrast(card)).ratio).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: test.info().outputPath(`ask-${lang}-${size}.png`) });
      await card.getByRole("button").last().click();
      await expect(page.getByText(ASK[lang])).toHaveCount(0);
      expect(api.writes("/api/email/tidy/senders/s-1")[0]?.body).toEqual({ choice: "DELETE" });
    });
  }
}

for (const [size, viewport] of [
  ["desktop", DESKTOP],
  ["phone", PHONE],
] as const) {
  test(`Home says how much went to Trash: ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await signIn(page, { flags: FLAGS_ON, handler: tidy() });
    await page.goto("/today");
    await expect(page.getByText("7 mails moved to Trash in the last 24 hours.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Review" })).toHaveAttribute(
      "href",
      "/settings/lanes#auto-delete",
    );
    await page.screenshot({ path: test.info().outputPath(`home-${size}.png`) });
  });

  test(`Settings: switches, senders and restore: ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const api = await signIn(page, { flags: FLAGS_ON, lang: "ko", handler: tidy() });
    await page.goto("/settings/lanes");
    const panel = page.locator("#auto-delete");
    await expect(panel).toBeVisible();
    await panel.scrollIntoViewIfNeeded();
    await expectTargets(panel);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await panel.screenshot({ path: test.info().outputPath(`settings-${size}.png`) });

    await panel.getByRole("switch", { name: "인증번호 메일" }).click();
    await expect(panel.getByRole("switch", { name: "인증번호 메일" })).toBeChecked();
    expect(api.writes("/api/email/tidy/settings")[0]?.body).toEqual({ codes: true });

    await panel.getByText("발신자 (1)").click();
    await panel.getByRole("button", { name: "Shop 메일 남겨 두기" }).click();
    await expect
      .poll(() => api.writes("/api/email/tidy/senders/s-2")[0]?.body)
      .toEqual({ choice: "KEEP" });

    await panel.getByRole("button", { name: /^되돌리기/ }).click();
    await expect(panel.getByText("되돌림")).toBeVisible();
    await expect(page.getByText(/앞으로 남겨 둡니다/)).toBeVisible();
  });
}

test("first day on a 390px phone: Home's line leads to one-tap restore", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await signIn(page, { flags: FLAGS_ON, lang: "ko", handler: tidy() });
  await page.goto("/today");
  await expect(page.getByText("최근 24시간 동안 메일 7통을 휴지통으로 옮겼습니다.")).toBeVisible();
  await page.getByRole("link", { name: "확인하기" }).click();
  const restore = page.locator("#auto-delete").getByRole("button", { name: /^되돌리기/ });
  await restore.click();
  await expect(page.locator("#auto-delete").getByText("되돌림")).toBeVisible();
  expect(api.writes("/api/email/tidy/moved/b-1/restore")).toHaveLength(1);
});

test("stopped after three restores: Home and Settings say why, a tap turns it on", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await signIn(page, { flags: FLAGS_ON, lang: "ko", handler: tidy(true, true) });
  const why = "하루에 메일을 3통 이상 되돌리셔서 자동 삭제를 껐습니다.";
  await page.goto("/today");
  await expect(page.getByText(why)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("stopped-home.png") });
  await page.getByRole("link", { name: "설정 열기" }).click();
  const panel = page.locator("#auto-delete");
  await expect(panel.getByText(why)).toBeVisible();
  await panel.screenshot({ path: test.info().outputPath("stopped-settings.png") });
  expect(api.writes("/api/email/tidy/settings")).toHaveLength(0);
  await panel.getByRole("switch", { name: "광고와 서비스 소식" }).click();
  await expect(panel.getByText(why)).toHaveCount(0);
  expect(api.writes("/api/email/tidy/settings")[0]?.body).toEqual({ promotions: true });
});
