import { expect, type Page, test } from "@playwright/test";
import en from "../src/lib/locales/en";
import ko from "../src/lib/locales/ko";
import zh from "../src/lib/locales/zh";

/**
 * Settings › Assistant › Replies, "Who Klorn may answer for you" (epic #1844,
 * PR2). The mock API keeps state, so an approval shows only because the server
 * saved it and the screen read it back.
 *
 * Run (the API is mocked; nothing else needs to be up):
 *   pnpm exec playwright test e2e/reply-approvals.spec.ts
 */

const LOCALES = { en, ko, zh } as const;
type LocaleCode = keyof typeof LOCALES;

interface GrantWire {
  id: string;
  inbox: string;
  inboxAddress: string;
  address: string;
  grantedAt: string;
  grantedVia: string;
  expiresAt: string | null;
  inEffect: boolean;
}

const PRIMARY = { inbox: "primary", address: "me@mine.example", status: "ready" };
const WORK = { inbox: "lia-1", address: "work@corp.example", status: "ready" };
const grant = (over: Partial<GrantWire> = {}): GrantWire => ({
  id: "g-1",
  inbox: "primary",
  inboxAddress: PRIMARY.address,
  address: "jane@example.com",
  grantedAt: "2026-11-29T03:00:00.000Z",
  grantedVia: "SETTINGS",
  expiresAt: null,
  inEffect: true,
  ...over,
});
const BOB = { inbox: "primary", address: "bob@example.com", sends: 3, authored: 1 };

interface MockState {
  grants: GrantWire[];
  suggestions: (typeof BOB)[];
  inboxes: { inbox: string; address: string | null; status: string }[];
  autoSend: string;
  mode: "BASIC" | "AUTO";
  /** The settings read (which carries the mode) fails. */
  failMode: boolean;
  language: LocaleCode;
  /** Answers the read with this instead of the state. */
  readOverride: { status: number; json: unknown } | null;
  /** Answers the next writes with this instead of applying them. */
  writeOverride: { status: number; json: unknown } | null;
  posts: unknown[];
  /** The account's pinned zone (MANUAL); null = Automatic. */
  pinnedZone: string | null;
}

async function open(page: Page, over: Partial<MockState> = {}): Promise<MockState> {
  const state: MockState = {
    grants: [],
    suggestions: [],
    inboxes: [PRIMARY],
    autoSend: "on",
    mode: "AUTO",
    failMode: false,
    language: "en",
    readOverride: null,
    writeOverride: null,
    posts: [],
    pinnedZone: null,
    ...over,
  };
  await page.addInitScript((language) => {
    localStorage.setItem("klorn-token", "e2e-test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language }));
  }, state.language);
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "u1",
          email: "operator@example.com",
          name: "Operator",
          plan: "PRO",
          role: "USER",
          timezone: state.pinnedZone ?? "Asia/Seoul",
          timezoneMode: state.pinnedZone ? "MANUAL" : "AUTO",
          googleConnected: true,
          googleNeedsReconnect: false,
          hasAnyMailSource: true,
        },
      },
    }),
  );
  await page.route("**/api/notifications**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/automations", (route) =>
    route.fulfill(
      state.failMode
        ? { status: 500, json: {} }
        : { json: { attentionMode: state.mode, replyTone: "MATCH_ME" } },
    ),
  );
  await page.route("**/api/autonomy/contacts", (route) => {
    if (route.request().method() === "GET") {
      const { grants, suggestions, inboxes, autoSend } = state;
      return route.fulfill(
        state.readOverride ?? { json: { grants, suggestions, inboxes, autoSend } },
      );
    }
    const body = route.request().postDataJSON() as { inbox: string; address: string };
    state.posts.push(body);
    if (state.writeOverride) return route.fulfill(state.writeOverride);
    const inboxAddress = state.inboxes.find((i) => i.inbox === body.inbox)?.address ?? "";
    state.grants = [...state.grants, grant({ ...body, id: `g-${body.address}`, inboxAddress })];
    state.suggestions = state.suggestions.filter((s) => s.address !== body.address);
    return route.fulfill({ status: 201, json: { success: true, grantId: "x", created: true } });
  });
  await page.route("**/api/autonomy/contacts/*", (route) => {
    if (state.writeOverride) return route.fulfill(state.writeOverride);
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    state.grants = state.grants.filter((g) => g.id !== id);
    return route.fulfill({ json: { success: true } });
  });
  await page.goto("/settings/assistant");
  await section(page, state.language).waitFor({ timeout: 90_000 });
  return state;
}

const section = (page: Page, language: LocaleCode = "en") =>
  page.getByRole("region", { name: LOCALES[language]["settings.approvals.title"] });
const fill = (text: string, vars: Record<string, string>) =>
  Object.entries(vars).reduce((out, [key, value]) => out.replace(`{${key}}`, value), text);
const allowName = (address: string, inbox: string) =>
  fill(en["settings.approvals.action.allowFor"], { address, inbox });
const removeName = (address: string, inbox: string = PRIMARY.address) =>
  fill(en["settings.approvals.action.removeFor"], { address, inbox });

test("allows one suggested person, then removes them, keeping keyboard focus", async ({ page }) => {
  const state = await open(page, { suggestions: [BOB] });
  const root = section(page);
  await expect(root.getByText(en["settings.approvals.notice.nobody"])).toBeVisible();

  await root.getByRole("button", { name: allowName(BOB.address, PRIMARY.address) }).click();
  const remove = root.getByRole("button", { name: removeName(BOB.address) });
  await expect(remove).toBeVisible();
  await expect(root.getByText(en["settings.approvals.notice.nobody"])).toHaveCount(0);
  expect(state.posts).toEqual([{ inbox: "primary", address: BOB.address, via: "SUGGESTION" }]);
  const title = root.getByRole("heading", { name: en["settings.approvals.title"] });
  await expect(title).toBeFocused();

  await remove.click();
  await expect(root.getByText(en["settings.approvals.empty"])).toBeVisible();
  await expect(root.getByText(en["settings.approvals.notice.nobody"])).toBeVisible();
  await expect(title).toBeFocused();
});

test("allows a typed address on the chosen inbox", async ({ page }) => {
  const state = await open(page, { inboxes: [PRIMARY, WORK] });
  const root = section(page);
  const address = root.getByLabel(en["settings.approvals.add.label"]);
  await address.fill(" carol@example.com ");
  await root.getByLabel(en["settings.approvals.add.inbox"]).selectOption("lia-1");
  await root
    .getByRole("button", { name: en["settings.approvals.action.allow"], exact: true })
    .click();
  await expect(
    root.getByRole("button", { name: removeName("carol@example.com", WORK.address) }),
  ).toBeVisible();
  expect(state.posts).toEqual([{ inbox: "lia-1", address: "carol@example.com", via: "SETTINGS" }]);
  await expect(address).toHaveValue("");
});

test("a refused address is explained and kept for correction, and allows nobody", async ({
  page,
}) => {
  const state = await open(page);
  state.writeOverride = { status: 400, json: { success: false, code: "INVALID_ADDRESS" } };
  const root = section(page);
  const address = root.getByLabel(en["settings.approvals.add.label"]);
  await address.fill("carol@example.com");
  await address.press("Enter");
  await expect(page.getByText(en["settings.approvals.error.invalidAddress"])).toBeVisible();
  await expect(address).toHaveValue("carol@example.com");
  await expect(root.getByText(en["settings.approvals.empty"])).toBeVisible();
});

test("a failed removal says it still applies and keeps showing it", async ({ page }) => {
  const state = await open(page, { grants: [grant()] });
  state.writeOverride = { status: 500, json: {} };
  const root = section(page);
  await root.getByRole("button", { name: removeName("jane@example.com") }).click();
  await expect(page.getByText(en["settings.approvals.error.remove"])).toBeVisible();
  await expect(root.getByText("jane@example.com")).toBeVisible();
});

test("a 404 that is not the API's own keeps the approval: it may still be in effect", async ({
  page,
}) => {
  const state = await open(page, { grants: [grant()] });
  const root = section(page);
  const remove = root.getByRole("button", { name: removeName("jane@example.com") });
  state.writeOverride = { status: 404, json: {} };
  await remove.click();
  await expect(page.getByText(en["settings.approvals.error.remove"])).toBeVisible();
  await expect(remove).toBeVisible();

  state.writeOverride = { status: 404, json: { success: false, code: "NOT_FOUND" } };
  state.grants = [];
  await remove.click();
  await expect(root.getByText(en["settings.approvals.empty"])).toBeVisible();
});

test("two clicks in the same instant send one approval", async ({ page }) => {
  const state = await open(page, { suggestions: [BOB] });
  const root = section(page);
  const allow = root.getByRole("button", { name: allowName(BOB.address, PRIMARY.address) });
  // Both before React can render the button disabled.
  await allow.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(root.getByRole("button", { name: removeName(BOB.address) })).toBeVisible();
  expect(state.posts).toHaveLength(1);
});

test("says nothing about auto mode when the saved mode could not be loaded", async ({ page }) => {
  await open(page, { failMode: true });
  const root = section(page);
  await expect(root.getByText(en["settings.approvals.empty"])).toBeVisible();
  await expect(root.getByText(en["settings.approvals.notice.nobody"])).toHaveCount(0);
});

test("a confirmed removal never reappears, even when the re-read fails", async ({ page }) => {
  const state = await open(page, { grants: [grant()] });
  const root = section(page);
  const remove = root.getByRole("button", { name: removeName("jane@example.com") });
  // The first read must have landed: only the one after the removal fails.
  await expect(remove).toBeVisible();
  state.readOverride = { status: 500, json: {} };
  await remove.click();
  await expect(root.getByText(en["settings.approvals.error.load"])).toBeVisible();
  await expect(root.getByText("jane@example.com")).toHaveCount(0);
});

test("an older API's answer is an error with a retry, never 'nobody is allowed'", async ({
  page,
}) => {
  const state = await open(page, {
    readOverride: { status: 200, json: { grants: [], suggestions: [] } },
  });
  const root = section(page);
  await expect(root.getByText(en["settings.approvals.error.load"])).toBeVisible();
  await expect(root.getByText(en["settings.approvals.empty"])).toHaveCount(0);
  state.readOverride = null;
  state.grants = [grant()];
  await root.getByRole("button", { name: en["common.tryAgain"] }).click();
  await expect(root.getByText("jane@example.com")).toBeVisible();
  await expect(root.getByText(en["settings.approvals.error.load"])).toHaveCount(0);
});

test("says why an approval or an inbox does not work, and offers no unusable inbox", async ({
  page,
}) => {
  await open(page, {
    inboxes: [{ inbox: "primary", address: null, status: "reconnect" }],
    grants: [
      grant({ inEffect: false }),
      grant({
        id: "g-2",
        inbox: "gone",
        inboxAddress: "old@corp.example",
        address: "dan@example.com",
        inEffect: false,
      }),
    ],
  });
  const root = section(page);
  const copy = (key: string, inbox: string) => root.getByText(fill(en[key] ?? "", { inbox }));
  await expect(copy("settings.approvals.grant.unavailable", PRIMARY.address)).toBeVisible();
  await expect(copy("settings.approvals.grant.changed", "old@corp.example")).toBeVisible();
  await expect(
    copy("settings.approvals.inbox.reconnect", en["settings.approvals.inbox.primary"] ?? ""),
  ).toBeVisible();
  await expect(root.getByText(en["settings.approvals.notice.nobody"])).toBeVisible();
  await expect(
    root.getByRole("link", { name: en["settings.approvals.inbox.accounts"] }),
  ).toHaveAttribute("href", /\/settings\/accounts/);
  await expect(root.getByLabel(en["settings.approvals.add.label"])).toHaveCount(0);
});

test.describe("in a browser set to Los Angeles", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  // 2026-11-29 03:00 UTC: still the 28th in Los Angeles, the 29th in Seoul.
  for (const [pinnedZone, day] of [
    [null, "Nov 28, 2026"],
    ["Asia/Seoul", "Nov 29, 2026"],
  ] as const) {
    test(`dates use the ${pinnedZone ? "zone pinned in Settings" : "device zone"}`, async ({
      page,
    }) => {
      await open(page, { grants: [grant()], pinnedZone });
      const detail = fill(en["settings.approvals.grant.detail"], {
        inbox: PRIMARY.address,
        date: day,
      });
      await expect(section(page).getByText(detail)).toBeVisible();
    });
  }
});

for (const [autoSend, key] of [
  ["paused", "settings.approvals.notice.paused"],
  ["plan", "settings.approvals.notice.plan"],
  ["org", "settings.approvals.notice.org"],
] as const) {
  test(`states the real sending status: ${autoSend}`, async ({ page }) => {
    await open(page, { autoSend, grants: [grant()] });
    await expect(section(page).getByText(en[key])).toBeVisible();
  });
}

/**
 * The lowest text contrast in the section, as painted: every ancestor
 * background is composited (tints are translucent) and any CSS colour,
 * oklch included, is read back as sRGB pixels. Disabled controls are exempt
 * (WCAG 1.4.3).
 */
async function lowestContrast(page: Page): Promise<{ ratio: number; text: string }> {
  return section(page).evaluate((root) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("no canvas");
    const luminance = (layers: string[]) => {
      ctx.clearRect(0, 0, 1, 1);
      for (const layer of layers) {
        ctx.fillStyle = layer;
        ctx.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    let worst = { ratio: Number.POSITIVE_INFINITY, text: "" };
    for (const el of root.querySelectorAll<HTMLElement>("*")) {
      const text = [...el.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent?.trim())
        .join("");
      if (!text || el.closest(":disabled") || el.tagName === "OPTION") continue;
      const layers: string[] = [];
      for (let at: HTMLElement | null = el; at; at = at.parentElement) {
        layers.unshift(getComputedStyle(at).backgroundColor);
      }
      const back = luminance(["#fff", ...layers]);
      const ink = luminance(["#fff", ...layers, getComputedStyle(el).color]);
      const ratio = (Math.max(back, ink) + 0.05) / (Math.min(back, ink) + 0.05);
      if (ratio < worst.ratio) worst = { ratio, text };
    }
    return worst;
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: every line of text, warnings included, has at least 4.5:1 contrast`, async ({
    page,
  }, info) => {
    await page.addInitScript((choice) => localStorage.setItem("klorn-theme", choice), theme);
    await open(page, {
      inboxes: [PRIMARY, { ...WORK, status: "reconnect" }],
      grants: [
        grant({ inEffect: false, inboxAddress: "old@mine.example" }),
        grant({ id: "g-2", inbox: "lia-1", inboxAddress: WORK.address, inEffect: false }),
      ],
      suggestions: [BOB],
    });
    const root = section(page);
    await expect(root.getByText(en["settings.approvals.notice.nobody"])).toBeVisible();
    // The app's own theme switch, not the browser's colour scheme.
    const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    expect(dark).toBe(theme === "dark");
    // One person on two inboxes: each button names the inbox it is for.
    for (const inbox of ["old@mine.example", WORK.address]) {
      const name = removeName("jane@example.com", inbox);
      await expect(root.getByRole("button", { name })).toHaveCount(1);
    }
    const worst = await lowestContrast(page);
    await root.screenshot({ path: info.outputPath(`approvals-${theme}.png`) });
    info.annotations.push({ type: "contrast", description: JSON.stringify(worst) });
    expect(worst.ratio, worst.text).toBeGreaterThanOrEqual(4.5);
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  for (const language of ["en", "ko", "zh"] as const) {
    test(`${language}: no sideways scroll, every control at least 44px tall`, async ({
      page,
    }, info) => {
      const long = `a-very-long-mailbox-name-that-must-wrap-${"x".repeat(40)}@example.com`;
      await open(page, {
        language,
        inboxes: [PRIMARY, WORK],
        grants: [grant(), grant({ id: "g-2", address: long, expiresAt: "2027-01-01T00:00:00Z" })],
        suggestions: [BOB],
      });
      const root = section(page, language);
      await expect(root.getByText(long)).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      for (const control of await root.locator("button, input, select, a").all()) {
        const box = await control.boundingBox();
        expect(
          box?.height ?? 0,
          await control.evaluate((el) => el.outerHTML),
        ).toBeGreaterThanOrEqual(44);
      }
      await root.screenshot({ path: info.outputPath(`approvals-${language}.png`) });
    });
  }
});
