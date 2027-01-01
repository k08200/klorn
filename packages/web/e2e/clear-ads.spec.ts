import {
  DESKTOP,
  expect,
  expectTargets,
  FLAGS_ON,
  HASH,
  type Handler,
  horizontalOverflow,
  type Lang,
  listMail,
  lowestContrast,
  mailbox,
  PHONE,
  settle,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * "Clear all advertising" in Mail and on Home (PLANS_V2_ENABLED, user.clearAds),
 * every API call mocked. PLANS_SHOTS=<dir> writes the pictures.
 */

const SHOTS = process.env.PLANS_SHOTS;
const SENDERS = [
  { address: "news@northwind.example", name: "Northwind Outlet", count: 9, unsubscribable: true },
  { address: "sale@shoes.example", name: "Blue Shoes", count: 6, unsubscribable: true },
  { address: "ad@hanbit.example", name: "한빛상점", count: 4, unsubscribable: false },
  { address: "offers@fly.example", name: null, count: 3, unsubscribable: true },
  {
    address: "hello@tea.example",
    name: "The Very Long Named Tea and Coffee Club",
    count: 2,
    unsubscribable: true,
  },
  { address: "deals@books.example", name: "Klee Books", count: 1, unsubscribable: true },
  { address: "deals@garden.example", name: "Garden & Co", count: 1, unsubscribable: true },
];
const TOTAL = SENDERS.reduce((sum, one) => sum + one.count, 0);

interface State {
  count: number;
  used?: boolean;
  plansV2?: boolean;
  proTrialEndsAt?: string;
}

function handler(state: State): Handler {
  const box = mailbox([listMail("e-1", "Your receipt"), listMail("e-2", "Minutes of Tuesday")]);
  return (call) => {
    if (call.path === "/api/auth/me") {
      const flags = {
        shellV3: true,
        peopleHome: true,
        entitled: true,
        clearAds: state.plansV2 !== false,
        proTrialEndsAt: state.proTrialEndsAt ?? null,
      };
      return { body: { user: { ...signedInUser(FLAGS_ON), ...flags } } };
    }
    if (call.path === "/api/email/actions/ads") {
      const senders = state.count === 0 ? 0 : SENDERS.length;
      return { body: { success: true, data: { count: state.count, senders, more: false } } };
    }
    if (call.path === "/api/email/actions/ads/plan") {
      const data = { planId: "p1", idsHash: HASH, count: TOTAL, more: false, senders: SENDERS };
      return { body: { success: true, data } };
    }
    if (call.path === "/api/email/actions/ads/clear") {
      if (state.used) {
        return {
          status: 403,
          body: {
            success: false,
            code: "WEEKLY_TASTE_USED",
            error: "Used",
            kind: "bulk",
            limit: 1,
            resetsAt: "2027-01-04T00:00:00.000Z",
          },
        };
      }
      const { leaveOut, unsubscribe } = call.body as { leaveOut: string[]; unsubscribe: boolean };
      const left = SENDERS.filter((one) => !leaveOut.includes(one.address));
      const succeeded = left.reduce((sum, one) => sum + one.count, 0);
      state.count = 0;
      const data = {
        batchId: "b-ads",
        status: "DONE",
        requested: succeeded,
        succeeded,
        failed: [],
        unsubscribed: unsubscribe ? left.filter((one) => one.unsubscribable).length : 0,
        unsubscribeFailed: 0,
      };
      return { body: { success: true, data } };
    }
    if (call.path === "/api/email/actions/b-ads/undo") {
      state.count = TOTAL;
      const data = { batchId: "b-ads", restored: TOTAL, failed: [], late: 0 };
      return { body: { success: true, data } };
    }
    if (call.path === "/api/today/needs-you") {
      return { body: { items: [], needsYouCount: 0, incomplete: [], generatedAt: "" } };
    }
    if (call.path === "/api/email/waiting-on") return { body: { minDays: 2, items: [] } };
    if (call.path === "/api/commitments/due-soon") return { body: { items: [] } };
    if (call.path === "/api/calendar") return { body: { events: [] } };
    return box.handler(call);
  };
}

const ACTION: Record<Lang, string> = {
  en: "Clear all advertising",
  ko: "광고 모두 정리",
  zh: "清理所有广告",
};

test.describe.configure({ timeout: 90_000 });

for (const [place, path] of [
  ["mail", "/email"],
  ["home", "/today"],
] as const) {
  for (const [lang, theme, size] of [
    ["en", "light", { width: 1280, height: 800 }],
    ["en", "dark", { width: 1280, height: 800 }],
    ["en", "light", PHONE],
    ["en", "dark", PHONE],
    ["ko", "light", { width: 360, height: 740 }],
    ["zh", "dark", { width: 360, height: 740 }],
  ] as const) {
    test(`one button, then who it is from (${place}, ${lang}, ${theme}, ${size.width})`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      await signIn(page, { flags: FLAGS_ON, handler: handler({ count: TOTAL }), lang, theme });
      await page.goto(path);
      const button = page.getByRole("button", { name: ACTION[lang] });
      await expect(button).toBeVisible();
      expect(await horizontalOverflow(page)).toBe(0);
      const name = `clear-ads-${place}-${lang}-${theme}-${size.width}`;
      if (SHOTS) {
        await settle(page);
        await page.screenshot({ path: `${SHOTS}/${name}.png` });
      }
      await button.click();
      const sheet = page.getByRole("dialog", { name: ACTION[lang] });
      await expect(sheet.getByRole("checkbox")).toHaveCount(6);
      await settle(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-sheet.png` });
      expect((await lowestContrast(sheet)).ratio).toBeGreaterThanOrEqual(4.5);
      expect(await horizontalOverflow(page)).toBe(0);
      if (size.width < 500) await expectTargets(sheet.getByRole("group"));
    });
  }
}

test("takes senders out, unsubscribes only when asked, and can be undone from Mail", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  const state = { count: TOTAL };
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state) });
  await page.goto("/email");
  await page.getByRole("button", { name: ACTION.en }).click();
  const sheet = page.getByRole("dialog", { name: ACTION.en });
  await expect(sheet.getByRole("switch")).not.toBeChecked();
  await sheet.getByRole("checkbox", { name: "Blue Shoes" }).uncheck();
  await sheet.getByRole("button", { name: "Show all 7 senders" }).click();
  await sheet.getByRole("switch", { name: "Also unsubscribe" }).click();
  await expect(sheet).toContainText("asks 5 of these senders");
  await sheet.getByRole("button", { name: "Archive 20 mails" }).click();
  await expect(sheet).toHaveCount(0);
  expect(api.writes("/api/email/actions/ads/clear")[0]?.body).toEqual({
    planId: "p1",
    idsHash: HASH,
    leaveOut: ["sale@shoes.example"],
    unsubscribe: true,
  });
  await expect(page.getByText("Unsubscribed from 5 senders")).toBeVisible();
  await expect(page.getByRole("button", { name: ACTION.en })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: ACTION.en })).toBeVisible();
});

test("Home shows it from five on, with an undo of its own", async ({ page }) => {
  const state = { count: 4 };
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state) });
  await page.goto("/today");
  await expect.poll(() => api.calls.some((call) => call.path.endsWith("/ads"))).toBe(true);
  await expect(page.getByRole("button", { name: ACTION.en })).toHaveCount(0);
  state.count = TOTAL;
  await page.reload();
  await page.getByRole("button", { name: ACTION.en }).click();
  await page.getByRole("button", { name: "Archive 26 mails" }).click();
  await expect(page.getByRole("status").filter({ hasText: "26" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => api.writes("/api/email/actions/b-ads/undo").length).toBe(1);
  await expect(page.getByRole("button", { name: ACTION.en })).toBeVisible();
});

test("a used-up week is said plainly and the choice stays", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/403/);
  await signIn(page, { flags: FLAGS_ON, handler: handler({ count: TOTAL, used: true }) });
  await page.goto("/email");
  await page.getByRole("button", { name: ACTION.en }).click();
  const sheet = page.getByRole("dialog", { name: ACTION.en });
  await sheet.getByRole("checkbox", { name: "Blue Shoes" }).uncheck();
  await sheet.getByRole("button", { name: "Archive 20 mails" }).click();
  await expect(page.getByRole("link", { name: "See what Pro does" })).toBeVisible();
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  await page.getByRole("link", { name: "See what Pro does" }).click({ trial: true });
  if (SHOTS) {
    await settle(page);
    await page.screenshot({ path: `${SHOTS}/clear-ads-used-up.png` });
  }
  await expect(sheet.getByRole("checkbox", { name: "Blue Shoes" })).not.toBeChecked();
});

test("nothing is asked while it is closed to the user", async ({ page }) => {
  const api = await signIn(page, {
    flags: FLAGS_ON,
    handler: handler({ count: TOTAL, plansV2: false }),
  });
  await page.goto("/email");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
  await expect(page.getByRole("button", { name: ACTION.en })).toHaveCount(0);
  expect(api.calls.some((call) => call.path.includes("/ads"))).toBe(false);
});

for (const [lang, view] of [
  ["en", DESKTOP],
  ["ko", PHONE],
  ["zh", PHONE],
] as const) {
  test(`Home says once that the free days of Pro have begun: ${lang}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-31T12:00:00Z"));
    await page.setViewportSize(view);
    const state = { count: 0, proTrialEndsAt: "2027-01-14T12:00:00.000Z" };
    await signIn(page, { flags: FLAGS_ON, lang, handler: handler(state) });
    await page.goto("/today");
    const notice = page.locator("section", { has: page.getByRole("link", { name: /Pro/ }) }).last();
    await expect(notice).toContainText("Pro");
    await expect(notice).not.toContainText("$");
    await settle(page);
    expect(await horizontalOverflow(page)).toBe(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/trial-begun-${lang}.png` });
    await notice.getByRole("button").click();
    await page.reload();
    await settle(page);
    await expect(page.getByText(/14/).filter({ hasText: "Pro" })).toHaveCount(0);
  });
}
