import { readableClipboard } from "./support/clipboard";
import {
  expect,
  expectTargets,
  FLAGS_ON,
  type Handler,
  horizontalOverflow,
  type Lang,
  lowestContrast,
  mailbox,
  PHONE,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Coupons kept from mail (COUPON_KEEP_ENABLED) at the quiet end of Home: copy the
 * code, open the mail, done. Every API call is mocked. COUPON_SHOTS=<dir> writes
 * the pictures.
 */

const SHOTS = process.env.COUPON_SHOTS;
const DESKTOP = { width: 1280, height: 800 };

const coupon = (id: string, over: Record<string, unknown>) => ({
  id,
  emailId: `mail-${id}`,
  mailHere: true,
  sender: "Northwind Support",
  kind: "coupon",
  percent: null,
  amount: null,
  currency: null,
  code: null,
  lastDay: null,
  ...over,
});
const COUPONS = [
  coupon("c1", { percent: 15, code: "SORRY15", lastDay: "2027-01-31" }),
  coupon("c2", {
    sender: "한빛상점 고객센터",
    kind: "gift",
    amount: 50000,
    currency: "KRW",
    code: "1188-2204-7719",
    lastDay: "2027-02-28",
  }),
  coupon("c3", {
    mailHere: false,
    sender: "Klee Books",
    kind: "credit",
    amount: 12.5,
    currency: "USD",
  }),
];

const MAIL = {
  id: "e1",
  gmailId: "g-e1",
  threadId: null,
  linkedInboxAccountId: null,
  from: "Dana Park <dana@example.com>",
  senderEmail: "dana@example.com",
  to: "first-user@example.com",
  subject: "Contract",
  body: "Can we move payment to 45 days?",
  snippet: null,
  date: new Date().toISOString(),
  attachments: [],
};
const WAITING = {
  id: "pushMail:e1",
  kind: "pushMail",
  sourceId: "e1",
  title: "Contract",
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

const BILLS = [
  {
    id: "b1",
    emailId: "mail-b1",
    mailHere: true,
    sender: "City Power",
    currency: "KRW",
    amount: 184000,
    previous: 100000,
    lastMonth: true,
  },
];

interface State {
  open: boolean;
  closeStatus: number;
  coupons: typeof COUPONS;
  /** Undefined: bills are closed to this user. */
  bills?: typeof BILLS;
}

function handler(state: State): Handler {
  const box = mailbox([]);
  return (call) => {
    if (call.path === "/api/auth/me") {
      const flags = {
        shellV3: true,
        peopleHome: true,
        entitled: true,
        couponKeep: state.open,
        billCompare: state.bills !== undefined,
      };
      return { body: { user: { ...signedInUser(FLAGS_ON), ...flags } } };
    }
    if (call.path === "/api/today/needs-you") {
      return { body: { items: [WAITING], needsYouCount: 1, incomplete: [], generatedAt: "" } };
    }
    if (call.path === "/api/bills") return { body: { bills: state.bills ?? [] } };
    if (call.path === "/api/bills/b1/close") {
      state.bills = [];
      return { body: { ok: true } };
    }
    if (call.path === "/api/coupons") return { body: { coupons: state.coupons } };
    const closed = /^\/api\/coupons\/([^/]+)\/close$/.exec(call.path)?.[1];
    if (closed) {
      if (state.closeStatus !== 200)
        return { status: state.closeStatus, body: { error: "Not found" } };
      state.coupons = state.coupons.filter((row) => row.id !== closed);
      return { body: { ok: true } };
    }
    if (call.path === "/api/email/e1") return { body: MAIL };
    if (call.path === "/api/email/e1/caution") return { body: { emailId: "e1", caution: null } };
    if (call.path === "/api/email/waiting-on") return { body: { minDays: 2, items: [] } };
    if (call.path === "/api/commitments/due-soon") return { body: { items: [] } };
    if (call.path === "/api/calendar") return { body: { events: [] } };
    return box.handler(call);
  };
}
const server = (over = {}): State => ({ open: true, closeStatus: 200, coupons: COUPONS, ...over });

const TITLE: Record<Lang, string> = {
  en: "Coupons to use",
  ko: "쓸 수 있는 쿠폰",
  zh: "可用的优惠券",
};

for (const [lang, theme, size] of [
  ["en", "light", DESKTOP],
  ["en", "dark", DESKTOP],
  ["en", "dark", PHONE],
  ["ko", "light", PHONE],
  ["ko", "light", DESKTOP],
  ["zh", "dark", PHONE],
] as const) {
  test(`shows what was kept (${lang}, ${theme}, ${size.width})`, async ({ page }) => {
    await page.setViewportSize(size);
    await signIn(page, { flags: FLAGS_ON, handler: handler(server()), lang, theme });
    await page.goto("/today");
    const rows = page.getByRole("region", { name: TITLE[lang] });
    await expect(rows.getByRole("listitem")).toHaveCount(2);
    await expect(rows).toContainText("15%");
    await expect(rows).toContainText("SORRY15");
    await expectTargets(rows);
    expect((await lowestContrast(rows)).ratio).toBeGreaterThanOrEqual(4.5);
    expect(await horizontalOverflow(page)).toBe(0);
    // Quiet: under the person who waits, whose mail stays the page's heading.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Contract");
    if (SHOTS) {
      await rows.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/a-home-${lang}-${theme}-${size.width}.png` });
    }
  });
}

test("copies the code, opens the rest, and Done takes one away", async ({ page, context }) => {
  await readableClipboard(page, context);
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(server()) });
  await page.goto("/today");
  const rows = page.getByRole("region", { name: "Coupons to use" });
  await rows.getByRole("button", { name: "SORRY15 Copy code" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("SORRY15");
  await expect(rows.getByRole("link", { name: "Open mail from Northwind" })).toHaveAttribute(
    "href",
    "/email/mail-c1?markRead=false&queue=all",
  );
  await rows.getByRole("button", { name: "1 more" }).click();
  await expect(rows.getByRole("listitem")).toHaveCount(3);
  await expect(rows).toContainText("$12.50 credit");
  await expect(rows).toContainText("no end date found");
  // Klorn no longer has that one's mail.
  await expect(rows.getByRole("link", { name: "Open mail from Klee Books" })).toHaveCount(0);
  await expect(rows.getByRole("link")).toHaveCount(2);
  await rows.getByRole("button", { name: "Done with 15% off from Northwind Support" }).click();
  await expect(rows.getByRole("listitem")).toHaveCount(2);
  await expect(rows.getByRole("heading")).toBeFocused();
  expect(api.writes("/api/coupons/c1/close")).toHaveLength(1);
});

test("after the last row the focus is on the open mail's heading", async ({ page }) => {
  await signIn(page, { flags: FLAGS_ON, handler: handler(server({ coupons: [COUPONS[0]] })) });
  await page.goto("/today");
  const rows = page.getByRole("region", { name: "Coupons to use" });
  await rows.getByRole("button", { name: /^Done with 15%/ }).press("Enter");
  await expect(rows).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
});

for (const lang of ["en", "ko", "zh"] as const) {
  test(`what a control is called contains what it shows (${lang})`, async ({ page }) => {
    await signIn(page, { flags: FLAGS_ON, handler: handler(server({ bills: BILLS })), lang });
    await page.goto("/today");
    const named = page.locator(".ph-kept :is(a, button)[aria-label]");
    await expect(named).toHaveCount(8);
    const wrong = await named.evaluateAll((all) =>
      all
        .map((one) => {
          const shown = [...one.childNodes].map((part) => part.textContent?.trim()).join(" ");
          return { shown, name: one.getAttribute("aria-label") ?? "" };
        })
        .filter(({ shown, name }) => !name.includes(shown)),
    );
    expect(wrong).toEqual([]);
  });
}

test("a refused Done puts it back and says so", async ({ page, consoleGuard, browserName }) => {
  consoleGuard.allow(/status of 503|API 503/);
  // Firefox hands the same refusal over without its words.
  if (browserName === "firefox") consoleGuard.allow(/^\[client error\] Error JSHandle@object$/);
  await signIn(page, { flags: FLAGS_ON, handler: handler(server({ closeStatus: 503 })) });
  await page.goto("/today");
  const rows = page.getByRole("region", { name: "Coupons to use" });
  await rows.getByRole("button", { name: /^Done with 15%/ }).click();
  await expect(page.getByText("Couldn't remove it.")).toBeVisible();
  await expect(rows).toContainText("SORRY15");
});

test("none kept, or not open to the user: nothing on Home, and closed asks nothing", async ({
  page,
}) => {
  const state = server({ coupons: [] });
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state) });
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Contract");
  await expect(page.getByTestId("people-coupons")).toHaveCount(0);
  state.open = false;
  api.calls.length = 0;
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Contract");
  expect(api.calls.filter((call) => call.path === "/api/coupons")).toEqual([]);
});

const BILL_LINE: Record<Lang, [title: string, line: string]> = {
  en: ["Bills higher than usual", "₩184,000 this month, ₩100,000 last month"],
  ko: ["평소보다 많이 나온 청구서", "이번 달 ₩184,000, 지난달 ₩100,000"],
  zh: ["比平时高的账单", "本月 ₩184,000，上月 ₩100,000"],
};

for (const [lang, theme, size] of [
  ["ko", "light", DESKTOP],
  ["ko", "dark", PHONE],
  ["en", "light", PHONE],
  ["zh", "dark", DESKTOP],
] as const) {
  test(`a higher bill stands beside the coupons (${lang}, ${theme}, ${size.width})`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const state = server({ bills: BILLS, coupons: COUPONS.slice(0, 1) });
    const api = await signIn(page, { flags: FLAGS_ON, handler: handler(state), lang, theme });
    await page.goto("/today");
    const [title, line] = BILL_LINE[lang];
    const rows = page.getByRole("region", { name: title });
    await expect(rows).toContainText(line);
    await expect(rows.getByRole("link")).toHaveAttribute(
      "href",
      "/email/mail-b1?markRead=false&queue=all",
    );
    await expectTargets(rows);
    expect((await lowestContrast(rows)).ratio).toBeGreaterThanOrEqual(4.5);
    expect(await horizontalOverflow(page)).toBe(0);
    if (SHOTS) {
      await page.getByTestId("people-coupons").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/b2-home-${lang}-${theme}-${size.width}.png` });
    }
    await rows.getByRole("button").click();
    await expect(rows).toHaveCount(0);
    // The last bill is gone with its heading: the coupons' has the focus.
    await expect(page.getByTestId("people-coupons").getByRole("heading")).toBeFocused();
    expect(api.writes("/api/bills/b1/close")).toHaveLength(1);
  });
}

test("bills closed to the user: nothing is asked", async ({ page }) => {
  const api = await signIn(page, { flags: FLAGS_ON, handler: handler(server()) });
  await page.goto("/today");
  await expect(page.getByTestId("people-coupons")).toBeVisible();
  expect(api.calls.filter((call) => call.path === "/api/bills")).toEqual([]);
});

test("the privacy page says what is kept, how long and when it goes", async ({ page }) => {
  await page.goto("/privacy");
  for (const said of [
    /a bill for 30 days, a coupon for up to a year.*deleted when you delete the mail/,
    /청구서는 30일, 쿠폰은 최대 1년/,
    /账单保留 30 天，优惠券最多保留一年/,
  ]) {
    await expect(page.getByText(said).last()).toBeVisible();
  }
});
