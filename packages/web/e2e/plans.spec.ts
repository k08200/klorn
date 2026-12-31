import type { Page } from "@playwright/test";
import {
  expect,
  expectTargets,
  FLAGS_ON,
  horizontalOverflow,
  type Lang,
  lowestContrast,
  rawKeys,
  settle,
  signedInUser,
  signIn,
  type Theme,
  test,
} from "./support/mail-cleanup";

/**
 * The plan screen of the plans of 31 December 2026 (PLANS_V2_ENABLED), every API
 * call mocked. PLANS_SHOTS=<dir> writes the pictures.
 */

const SHOTS = process.env.PLANS_SHOTS;
const TASTES = [
  { kind: "reply_draft", used: 3, limit: 10 },
  { kind: "question", used: 9, limit: 15 },
  { kind: "from_mail", used: 0, limit: 5 },
  { kind: "summary", used: 5, limit: 5 },
  { kind: "bulk", used: 0, limit: 1 },
];
const NEXT_WEEK = "2027-01-04T00:00:00.000Z";
const SUBSCRIBED = {
  subscriptionStatus: "active",
  renewsAt: "2027-01-31T00:00:00.000Z",
  hasPaddleCustomer: true,
  canCancelInApp: true,
  canChangePlan: true,
};
const STATES: Record<string, Record<string, unknown>> = {
  free: { plan: "FREE", planName: "Free", tastes: TASTES, tastesResetAt: NEXT_WEEK },
  trial: { plan: "FREE", planName: "Pro", proTrialEndsAt: "2027-01-14T09:30:00.000Z" },
  pro: { plan: "PRO", planName: "Pro", ...SUBSCRIBED },
  max: { plan: "MAX", planName: "Max", ...SUBSCRIBED },
};

interface Options {
  state: string;
  width?: number;
  lang?: Lang;
  theme?: Theme;
  now?: string;
  more?: Record<string, unknown>;
  preview?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

async function openPlans(page: Page, o: Options): Promise<{ posts: string[] }> {
  const posts: string[] = [];
  const free = o.state === "free";
  const status: Record<string, unknown> = {
    messageCount: 12,
    tokenUsage: 0,
    estimatedCost: 0,
    stripeId: null,
    webCheckoutAvailable: true,
    maxCheckoutAvailable: true,
    canChangePlan: false,
    plansV2: true,
    planExtras: ["coupons", "auto_tidy", "bills"],
    maxPriceCents: 4999,
    trialDays: 0,
    ...STATES[o.state],
    ...o.more,
  };
  await page.clock.setFixedTime(new Date(o.now ?? "2026-12-31T12:00:00Z"));
  await page.setViewportSize({ width: o.width ?? 1280, height: 900 });
  await signIn(page, {
    flags: FLAGS_ON,
    lang: o.lang,
    theme: o.theme,
    handler: (call) => {
      if (call.path === "/api/auth/me") {
        const plan = {
          plan: status.plan,
          plansV2: true,
          entitled: !free,
          newFree: free,
          shellV3: true,
          peopleHome: true,
        };
        return { body: { user: { ...signedInUser(FLAGS_ON), ...plan } } };
      }
      if (call.path === "/api/billing/status") return { body: status };
      if (call.path === "/api/usage/share") {
        const share = {
          percent: o.extra ? 100 : 24,
          resetsAt: NEXT_WEEK,
          state: "open",
          ownKey: false,
          extra: o.extra,
        };
        return { body: { share } };
      }
      if (call.path === "/api/usage/conversations") return { body: { conversations: [] } };
      if (call.path === "/api/usage") {
        return { status: 503, body: { error: "not part of this test" } };
      }
      if (call.path === "/api/billing/change-plan" || call.path === "/api/billing/checkout") {
        const body = call.body as { plan: string; preview?: boolean };
        posts.push(`${call.path} ${body.plan}${body.preview ? " preview" : ""}`);
        if (body.preview) return { body: o.preview ?? {} };
        if (call.path === "/api/billing/checkout") return { status: 503, body: { error: "x" } };
        Object.assign(status, STATES[body.plan.toLowerCase()]);
        return { body: { plan: body.plan } };
      }
      return undefined;
    },
  });
  await page.goto("/settings/plan");
  await expect(page.locator("[data-plan=PRO]")).toBeVisible();
  await settle(page);
  return { posts };
}

/** The whole screen in one picture: the page scrolls inside, so the window is made tall. */
async function picture(page: Page, width: number, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.setViewportSize({ width, height: width < 1000 ? 4200 : 2400 });
  await page.addStyleTag({
    content: "nextjs-portal,[data-standing],nav{display:none!important}",
  });
  await settle(page);
  await page.screenshot({ path: `${SHOTS}/plan-screen-${name}.png` });
}

const card = (page: Page, plan: string) => page.locator(`[data-plan=${plan}]`);

test.beforeEach(({ consoleGuard }) => {
  // The usage table below the plans is another screen and is left out here.
  consoleGuard.allow(/50[03]|usage|checkout/i);
});

for (const width of [360, 390, 1280]) {
  for (const theme of ["light", "dark"] as const) {
    for (const lang of ["en", "ko", "zh"] as const) {
      test(`fits and is readable: ${width} ${theme} ${lang}`, async ({ page }) => {
        await openPlans(page, { state: "free", width, theme, lang });
        expect(await horizontalOverflow(page)).toBe(0);
        const main = page.locator("main");
        expect((await lowestContrast(main)).ratio).toBeGreaterThanOrEqual(4.5);
        expect(await rawKeys(main)).toEqual([]);
        if (width < 1000)
          for (const p of ["FREE", "PRO", "MAX"]) await expectTargets(card(page, p));
        await expect(main).not.toContainText(/\bbeta\b/i);
        await picture(page, width, `free-${width}-${theme}-${lang}`);
      });
    }
  }
}

for (const state of ["trial", "pro", "max"]) {
  for (const width of [390, 1280]) {
    test(`shows the ${state} account at ${width}`, async ({ page }) => {
      await openPlans(page, { state, width, lang: width === 390 ? "ko" : "en" });
      expect(await horizontalOverflow(page)).toBe(0);
      await picture(page, width, `${state}-${width}`);
    });
  }
}

test("Pro shows its former price until the end of 31 March 2027, Max never one", async ({
  page,
}) => {
  await openPlans(page, { state: "free", now: "2027-03-31T23:59:00Z" });
  await expect(card(page, "PRO").locator("s")).toHaveText("$29.99");
  await expect(card(page, "PRO").locator("s")).toHaveAttribute("aria-hidden", "true");
  await expect(card(page, "PRO")).toContainText("Was $29.99, now");
  await expect(card(page, "PRO")).toContainText("$19.99");
  await expect(card(page, "MAX")).toContainText("$49.99");
  await expect(card(page, "MAX").locator("s")).toHaveCount(0);
});

test("from 1 April 2027 only 19.99 is shown", async ({ page }) => {
  await openPlans(page, { state: "free", now: "2027-04-01T00:00:00Z" });
  await expect(card(page, "PRO")).toContainText("$19.99");
  await expect(card(page, "PRO")).not.toContainText("29.99");
});

test("Free chooses Pro or Max; companies write a mail", async ({ page }) => {
  const { posts } = await openPlans(page, { state: "free" });
  await card(page, "MAX").getByRole("button", { name: "Choose Max" }).click();
  await expect.poll(() => posts).toEqual(["/api/billing/checkout MAX"]);
  await expect(card(page, "FREE")).toContainText("Current plan");
  await expect(page.getByRole("link", { name: "Contact us" })).toHaveAttribute("href", /^mailto:/);
});

test("Pro changes to Max only after the cost was said", async ({ page }) => {
  const preview = {
    dueNow: 2904,
    thenMonthly: 4999,
    currency: "USD",
    nextBilledAt: "2027-01-31T00:00:00Z",
  };
  const { posts } = await openPlans(page, { state: "pro", preview });
  const button = card(page, "MAX").getByRole("button", { name: "Change to Max" });
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Change to Max?" });
  await expect(dialog).toContainText("You pay $29.04 now for the rest of this month");
  await expect(dialog).toContainText("$49.99 a month");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(posts).toEqual(["/api/billing/change-plan MAX preview"]);
  await button.click();
  await dialog.getByRole("button", { name: "Change to Max" }).click();
  await expect(card(page, "MAX")).toContainText("Current plan");
  expect(posts.at(-1)).toBe("/api/billing/change-plan MAX");
});

for (const lang of ["en", "ko", "zh"] as const) {
  test(`extra usage says what is left and what 10 dollars add: ${lang}`, async ({ page }) => {
    const extra = { leftPercent: 140, packPercent: 250, onSale: true };
    const width = lang === "en" ? 1280 : 360;
    await openPlans(page, { state: "pro", extra, lang, width });
    expect(await horizontalOverflow(page)).toBe(0);
    const buy = page.getByRole("button", { name: /\$10/ });
    await expect(buy).toBeVisible();
    expect((await buy.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await expect(page.locator("main")).toContainText("140%");
    await expect(page.locator("main")).toContainText("250%");
    await picture(page, width, `extra-${lang}`);
  });
}

test("what is switched off is not named, and Max waits until it is on sale", async ({ page }) => {
  await openPlans(page, { state: "free", more: { planExtras: [], maxCheckoutAvailable: false } });
  await expect(page.locator("main")).not.toContainText(/coupon|advertising away|bill went up/i);
  await expect(card(page, "MAX")).toContainText("Not on sale yet");
});
