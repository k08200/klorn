import { expect, type Locator, type Page, test } from "@playwright/test";
import en from "../src/lib/locales/en";
import ko from "../src/lib/locales/ko";
import zh from "../src/lib/locales/zh";
import { settle } from "./support/mail-cleanup";

/**
 * Settings › Integrations › Connected apps (step A7 PR 5). The mock API keeps
 * state, so an app leaves the list only because the server disconnected it.
 *
 * Run (the API is mocked; nothing else needs to be up):
 *   pnpm exec playwright test e2e/connected-apps.spec.ts
 */

const LOCALES = { en, ko, zh } as const;
type LocaleCode = keyof typeof LOCALES;
type Answer = { status: number; json: unknown };

interface AppWire {
  id: string;
  name: string;
  permission: "read" | "read_write";
  connectedAt: string;
  lastUsedAt: string | null;
}

const app = (over: Partial<AppWire> = {}): AppWire => ({
  id: "g-claude",
  name: "Claude",
  permission: "read",
  connectedAt: "2026-12-01T03:00:00.000Z",
  lastUsedAt: "2026-12-02T01:30:00.000Z",
  ...over,
});

/** Fastify's answer for a route that does not exist, which is what a dark route gives. */
const dark = (method: string, path: string): Answer => ({
  status: 404,
  json: { message: `Route ${method}:${path} not found`, error: "Not Found", statusCode: 404 },
});

interface MockState {
  apps: AppWire[];
  writeTools: boolean;
  language: LocaleCode;
  /** Answers the list with this instead of the state. */
  listOverride: Answer | null;
  /** Answers a disconnect with this instead of applying it. */
  disconnectOverride: Answer | null;
  /** Hold an answer until released. */
  holdDisconnect: Promise<void> | null;
  holdList: Promise<void> | null;
  holdActivity: Promise<void> | null;
  activity: Record<string, unknown[]>;
  /** Answers an app's activity with this instead of the state. */
  activityOverride: Answer | null;
  disconnects: string[];
  listReads: number;
  listAnswers: number;
}

async function open(page: Page, over: Partial<MockState> = {}): Promise<MockState> {
  const state: MockState = {
    apps: [],
    writeTools: false,
    language: "en",
    listOverride: null,
    disconnectOverride: null,
    holdDisconnect: null,
    holdList: null,
    holdActivity: null,
    activity: {},
    activityOverride: null,
    disconnects: [],
    listReads: 0,
    listAnswers: 0,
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
          timezone: "Asia/Seoul",
          timezoneMode: "MANUAL",
          googleConnected: true,
          googleNeedsReconnect: false,
          hasAnyMailSource: true,
        },
      },
    }),
  );
  await page.route("**/api/notifications**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/keys", (route) => route.fulfill({ json: { keys: [] } }));
  await page.route("**/api/mcp-oauth/grants", async (route) => {
    state.listReads += 1;
    if (state.holdList) await state.holdList;
    const flag = state.writeTools ? { writeToolsAvailable: true } : {};
    await route.fulfill(state.listOverride ?? { json: { apps: state.apps, ...flag } });
    state.listAnswers += 1;
  });
  await page.route("**/api/mcp-oauth/grants/*", async (route) => {
    expect(route.request().method()).toBe("DELETE");
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    state.disconnects.push(id);
    if (state.holdDisconnect) await state.holdDisconnect;
    if (state.disconnectOverride) return route.fulfill(state.disconnectOverride);
    state.apps = state.apps.filter((a) => a.id !== id);
    return route.fulfill({ json: { disconnected: true } });
  });
  await page.route("**/api/mcp-oauth/grants/*/activity", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
    if (state.holdActivity) await state.holdActivity;
    return route.fulfill(
      state.activityOverride ?? { json: { activity: state.activity[id] ?? [] } },
    );
  });
  await page.goto("/settings/integrations");
  await page
    .getByRole("heading", { name: LOCALES[state.language]["settings.section.apiKeys"] })
    .waitFor({ timeout: 90_000 });
  return state;
}

const section = (page: Page, language: LocaleCode = "en") =>
  page.getByRole("region", { name: LOCALES[language]["settings.connectedApps.title"] });
const heading = (page: Page) =>
  page.getByRole("heading", { name: en["settings.connectedApps.title"] });
const rowsOf = (page: Page) => section(page).getByRole("listitem");
const disconnectButtons = (page: Page) =>
  rowsOf(page).getByRole("button", { name: new RegExp(`^${en["settings.disconnect"]} `) });
const activityToggles = (page: Page) =>
  section(page).getByRole("button", { name: new RegExp(en["settings.apiKeys.activity.toggle"]) });
const dialog = (page: Page) => page.getByRole("dialog");
const confirmDisconnect = (page: Page) =>
  dialog(page).getByRole("button", { name: en["settings.disconnect"] });

/** When `app()` was connected, as its row shows it in the account's time zone (Asia/Seoul). */
const CONNECTED = /Dec 1, 2026, 12:00:00\sPM/;

/** A string with its name and date filled in, for getByText. */
function filled(key: keyof typeof en, name: string, date: RegExp = CONNECTED): RegExp {
  const literal = (text = "") => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const [before, after] = en[key].replace("{name}", name).split("{date}");
  return new RegExp(`${literal(before)}${date.source}${literal(after)}`);
}

/** A promise for a mock to wait on, and the function that lets it go. */
function gate(): { wait: Promise<void>; release: () => void } {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release: () => release() };
}

/** How faded a PendingButton is: the button, its label (last child) and its spinner. */
function look(button: Locator) {
  return button.evaluate((el) => {
    const s = getComputedStyle(el);
    const label = el.lastElementChild;
    const spinner = el.querySelector(".animate-spin");
    return {
      button: s.opacity,
      ring: s.outlineWidth,
      label: label ? getComputedStyle(label).opacity : null,
      spinner: spinner ? getComputedStyle(spinner).opacity : null,
    };
  });
}

/**
 * Records what each activity panel's status region (role="status" inside a
 * role="group") says in the first frame it is in the page and 50 ms later: a
 * region that arrives with its text is often not read out.
 */
async function watchStatusRegions(page: Page) {
  await page.evaluate(() => {
    const seen: { firstFrame?: string; after50ms?: string }[] = [];
    Object.assign(window, { statusRegionsWhenNew: seen });
    new MutationObserver((records) => {
      const statuses = records
        .flatMap((r) => [...r.addedNodes])
        .filter((node): node is Element => node instanceof Element)
        .flatMap((el) => [el, ...el.querySelectorAll("*")])
        .filter((el) => el.getAttribute("role") === "status" && el.closest('[role="group"]'));
      for (const status of statuses) {
        const entry: { firstFrame?: string; after50ms?: string } = {};
        seen.push(entry);
        requestAnimationFrame(() => {
          entry.firstFrame = status.textContent ?? "";
        });
        setTimeout(() => {
          entry.after50ms = status.textContent ?? "";
        }, 50);
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
}

const statusRegionsWhenNew = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { statusRegionsWhenNew: unknown[] }).statusRegionsWhenNew,
  );

test.describe("when there is nothing to show", () => {
  test("stays hidden, with the rest of the page in place, while MCP OAuth is off", async ({
    page,
  }) => {
    const state = await open(page, { listOverride: dark("GET", "/api/mcp-oauth/grants") });
    await expect.poll(() => state.listReads).toBeGreaterThan(0);
    await expect(page.getByText(en["settings.apiKeys.intro"])).toBeVisible();
    await expect(page.getByText(en["settings.connectedApps.title"])).toHaveCount(0);
  });

  test("says so when no app is connected", async ({ page }) => {
    await open(page);
    await expect(section(page).getByText(en["settings.connectedApps.empty"])).toBeVisible();
  });
});

test.describe("a list it cannot load", () => {
  const failures: [string, Answer][] = [
    ["a server error", { status: 500, json: { error: "Something went wrong" } }],
    ["a 404 that is not a dark route's", { status: 404, json: {} }],
    ["an answer it cannot read", { status: 200, json: { apps: [{ id: "g-1" }] } }],
  ];
  for (const [what, listOverride] of failures) {
    test(`is an error with a retry, never "no apps": ${what}`, async ({ page }) => {
      const state = await open(page, { listOverride, apps: [app()] });
      const root = section(page);
      await expect(root.getByText(en["settings.connectedApps.error.loadTitle"])).toBeVisible();
      await expect(root.getByText(en["settings.connectedApps.error.load"])).toBeVisible();
      await expect(root.getByText(en["settings.connectedApps.empty"])).toHaveCount(0);

      state.listOverride = null;
      await root.getByRole("button", { name: en["common.tryAgain"] }).click();
      await expect(rowsOf(page).getByText("Claude", { exact: true })).toBeVisible();
      await expect(root.getByRole("alert")).toHaveCount(0);
    });
  }

  test("says it is loading on Retry, keeps focus, and shows the error again if it fails again", async ({
    page,
  }) => {
    const failing: Answer = { status: 500, json: {} };
    const state = await open(page, { listOverride: failing, apps: [app()] });
    const root = section(page);
    const alert = root.getByRole("alert");
    await expect(alert).toBeVisible();

    for (const answer of [failing, null]) {
      const { wait, release } = gate();
      state.holdList = wait;
      state.listOverride = answer;
      await root.getByRole("button", { name: en["common.tryAgain"] }).click();
      await expect(heading(page)).toBeFocused();
      await expect(root.getByRole("status").getByText(en["common.loading"])).toBeVisible();
      await expect(alert).toHaveCount(0);
      release();
      await expect(root.getByText(en["common.loading"])).toHaveCount(0);
      await expect(alert).toHaveCount(answer ? 1 : 0);
    }
    await expect(rowsOf(page).getByText("Claude", { exact: true })).toBeVisible();
    await expect(heading(page)).toBeFocused();
  });
});

test("shows what each app may do, and tells two connections of one app apart", async ({ page }) => {
  await open(page, {
    writeTools: true,
    apps: [
      app({ id: "g-2", connectedAt: "2026-12-01T09:00:00.000Z", lastUsedAt: null }),
      app({ permission: "read_write" }),
    ],
  });
  const [readOnly, readWrite] = [rowsOf(page).nth(0), rowsOf(page).nth(1)];
  await expect(rowsOf(page)).toHaveCount(2);
  await expect(section(page).getByText(en["settings.connectedApps.intro"])).toBeVisible();
  await expect(readOnly).toContainText(en["settings.apiKeys.permission.read"]);
  await expect(readOnly).not.toContainText(en["settings.connectedApps.canWrite"]);
  await expect(readOnly).toContainText(en["settings.connectedApps.neverUsed"]);
  // 09:00 UTC in the account's time zone.
  await expect(readOnly).toContainText(/6:00:00\sPM/);
  await expect(readWrite).toContainText(en["settings.apiKeys.permission.readWrite"]);
  await expect(readWrite).toContainText(en["settings.connectedApps.canWrite"]);
  await expect(readWrite).toContainText(CONNECTED);
  const names = await disconnectButtons(page).evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute("aria-label")),
  );
  expect(new Set(names).size).toBe(2);
});

test.describe("disconnecting", () => {
  const CHATGPT = app({ id: "g-chatgpt", name: "ChatGPT" });

  test("asks first, ends only the chosen app, and keeps keyboard focus, for the last one too", async ({
    page,
  }) => {
    const state = await open(page, { apps: [CHATGPT, app()] });
    const chatgpt = disconnectButtons(page).first();

    await chatgpt.click();
    await expect(
      dialog(page).getByText(filled("settings.connectedApps.confirm.message", "ChatGPT")),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(chatgpt).toBeFocused();
    expect(state.disconnects).toEqual([]);

    await chatgpt.click();
    await confirmDisconnect(page).click();
    await expect(
      page.getByText(filled("settings.connectedApps.disconnected", "ChatGPT")),
    ).toBeVisible();
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(rowsOf(page).getByText("Claude", { exact: true })).toBeVisible();
    await expect(heading(page)).toBeFocused();
    expect(state.disconnects).toEqual(["g-chatgpt"]);

    await disconnectButtons(page).first().click();
    await confirmDisconnect(page).click();
    await expect(section(page).getByText(en["settings.connectedApps.empty"])).toBeVisible();
    await expect(heading(page)).toBeFocused();
  });

  test("says which of two connections of one app it ends", async ({ page }) => {
    const sevenSecondsLater = app({ id: "g-later", connectedAt: "2026-12-01T03:00:07.000Z" });
    const state = await open(page, { apps: [sevenSecondsLater, app()] });
    const later = /Dec 1, 2026, 12:00:07\sPM/;

    await disconnectButtons(page).first().click();
    await expect(
      dialog(page).getByText(filled("settings.connectedApps.confirm.message", "Claude", later)),
    ).toBeVisible();
    await confirmDisconnect(page).click();
    await expect(
      page.getByText(filled("settings.connectedApps.disconnected", "Claude", later)),
    ).toBeVisible();
    expect(state.disconnects).toEqual(["g-later"]);
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(rowsOf(page).first()).toContainText(CONNECTED);
  });

  test("keeps the app, focus and one request until the server has answered", async ({ page }) => {
    const { wait, release } = gate();
    const state = await open(page, { holdDisconnect: wait, apps: [CHATGPT, app()] });
    const [pressed, other] = [disconnectButtons(page).nth(0), disconnectButtons(page).nth(1)];
    await pressed.click();
    await confirmDisconnect(page).click();
    await expect.poll(() => state.disconnects).toEqual(["g-chatgpt"]);

    await expect(rowsOf(page)).toHaveCount(2);
    await expect(pressed).toBeFocused();
    await expect(pressed).toHaveAttribute("aria-busy", "true");
    await expect(other).toHaveAttribute("aria-disabled", "true");
    // It keeps focus, so it is not `disabled`: a press must still do nothing.
    await other.click({ force: true });
    await expect(dialog(page)).toHaveCount(0);

    release();
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(disconnectButtons(page).first()).not.toHaveAttribute("aria-disabled");
    expect(state.disconnects).toEqual(["g-chatgpt"]);
  });

  test("keeps the focus ring at full strength on a button that waits", async ({ page }) => {
    const { wait, release } = gate();
    await open(page, { holdDisconnect: wait, apps: [CHATGPT, app()] });
    const [pressed, other] = [disconnectButtons(page).nth(0), disconnectButtons(page).nth(1)];
    await pressed.click();
    await confirmDisconnect(page).click();
    await expect(other).toHaveAttribute("aria-disabled", "true");
    await expect(pressed).toHaveAttribute("aria-busy", "true");

    // Off and unfocused, the whole button is faded, as before.
    await expect.poll(() => look(other)).toMatchObject({ button: "0.6" });
    // Focused from the keyboard, only its label is: opacity on the button
    // would fade its focus ring with it.
    for (const button of [other, pressed]) {
      await page.keyboard.press("Shift");
      await button.focus();
      await expect
        .poll(() => look(button))
        .toEqual({
          button: "1",
          ring: "2px",
          label: "0.6",
          spinner: button === pressed ? "1" : null,
        });
    }
    release();
    await expect(rowsOf(page)).toHaveCount(1);
  });

  test("announces each result from a live region that was there before it", async ({ page }) => {
    const state = await open(page, { apps: [CHATGPT, app()] });
    const region = page.getByTestId("toast-region");
    // role="status" is polite and role="alert" assertive, without aria-live.
    const polite = region.locator('[role="status"]');
    const assertive = region.locator('[role="alert"]');
    // A region added together with its text is often not read out.
    await expect(polite).toHaveCount(1);
    await expect(assertive).toHaveCount(1);
    await expect(polite).toBeEmpty();
    await expect(assertive).toBeEmpty();
    await polite.evaluate((el) => el.setAttribute("data-e2e-mark", "polite"));
    await assertive.evaluate((el) => el.setAttribute("data-e2e-mark", "assertive"));

    await disconnectButtons(page).first().click();
    await confirmDisconnect(page).click();
    const marked = (name: string) => region.locator(`[data-e2e-mark="${name}"]`);
    await expect(marked("polite")).toContainText(
      filled("settings.connectedApps.disconnected", "ChatGPT"),
    );
    // Only what is added is read, not the whole stack again (#669): both
    // roles are atomic unless told otherwise. A toast has no live role of its own.
    for (const name of ["polite", "assertive"]) {
      await expect(marked(name)).toHaveAttribute("aria-atomic", "false");
      await expect(marked(name).locator("[role], [aria-live]")).toHaveCount(0);
    }

    state.disconnectOverride = { status: 500, json: {} };
    await disconnectButtons(page).first().click();
    await confirmDisconnect(page).click();
    await expect(marked("assertive")).toContainText(
      filled("settings.connectedApps.error.disconnect", "Claude"),
    );
    await expect(marked("polite")).not.toContainText(
      filled("settings.connectedApps.error.disconnect", "Claude"),
    );
  });

  test("lets a toast be dismissed with a 44px target and a ring that shows on its colour", async ({
    page,
  }) => {
    await open(page, { apps: [CHATGPT, app()] });
    await disconnectButtons(page).first().click();
    await confirmDisconnect(page).click();
    const dismiss = page
      .getByTestId("toast-region")
      .getByRole("button", { name: en["toast.dismiss"] });
    // Focus pauses its timer, so the toast stays while it is measured.
    await page.keyboard.press("Shift");
    await dismiss.focus();
    // Measured at rest: while the toast slides in, its box can round to 43.9999.
    await settle(page);
    const box = await dismiss.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    const ring = () =>
      dismiss.evaluate((el) => {
        const s = getComputedStyle(el);
        const icon = el.querySelector("svg");
        return {
          width: s.outlineWidth,
          style: s.outlineStyle,
          // The accent ring can vanish into a solid toast: it takes the toast's text colour.
          sameAsText: s.outlineColor === s.color,
          // Drawn inside, so it never lands on the page behind the toast.
          inside: Number.parseFloat(s.outlineOffset) <= 0,
          opacity: s.opacity,
          icon: icon ? getComputedStyle(icon).opacity : null,
        };
      });
    // Polled: the glyph's opacity eases in.
    await expect.poll(ring).toEqual({
      width: "2px",
      style: "solid",
      sameAsText: true,
      inside: true,
      opacity: "1",
      icon: "1",
    });
    await page.keyboard.press("Enter");
    await expect(dismiss).toHaveCount(0);
  });

  test("does not take focus from someone who has moved on meanwhile", async ({ page }) => {
    const { wait, release } = gate();
    await open(page, { holdDisconnect: wait, apps: [CHATGPT, app()] });
    await disconnectButtons(page).first().click();
    await confirmDisconnect(page).click();
    const keyName = page.getByPlaceholder(en["settings.apiKeys.namePlaceholder"]);
    await keyName.focus();
    release();
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(keyName).toBeFocused();
  });

  // Safari gives a clicked button no focus: the page's <main> gets it instead.
  test("moves focus to the heading when it was only on the page's main area", async ({ page }) => {
    const { wait, release } = gate();
    await open(page, { holdDisconnect: wait, apps: [CHATGPT, app()] });
    await disconnectButtons(page).first().click();
    await confirmDisconnect(page).click();
    await page.locator("#main").evaluate((main) => (main as HTMLElement).focus());
    release();
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(heading(page)).toBeFocused();
  });

  test("gives focus back to its button on Cancel, also where a click gives it none", async ({
    page,
  }) => {
    await open(page, { apps: [app()] });
    const button = disconnectButtons(page).first();
    // click() without a pointer focuses nothing, as a click in Safari does.
    await button.evaluate((element) => (element as HTMLElement).click());
    await dialog(page).getByRole("button", { name: en["common.cancel"] }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test("shows no old error while the reload after a disconnect runs", async ({ page }) => {
    const apps = [app({ id: "g-3", name: "Third" }), CHATGPT, app()];
    const state = await open(page, { apps });
    const root = section(page);
    const alert = root.getByRole("alert");
    // The first load must land before the list starts failing.
    await expect(rowsOf(page)).toHaveCount(3);
    state.listOverride = { status: 500, json: {} };
    await disconnectButtons(page).first().click();
    await confirmDisconnect(page).click();
    await expect(alert).toBeVisible();

    // A slow Retry, then a disconnect whose reload is slow too.
    const retry = gate();
    state.holdList = retry.wait;
    await root.getByRole("button", { name: en["common.tryAgain"] }).click();
    await expect(alert).toHaveCount(0);
    const reload = gate();
    const reads = state.listReads;
    await disconnectButtons(page).first().click();
    state.holdList = reload.wait;
    await confirmDisconnect(page).click();
    await expect.poll(() => state.listReads).toBe(reads + 1);

    const answers = state.listAnswers;
    retry.release();
    await expect.poll(() => state.listAnswers).toBe(answers + 1);
    await expect(root.getByRole("status").getByText(en["common.loading"])).toBeVisible();
    await expect(alert).toHaveCount(0);
    state.listOverride = null;
    reload.release();
    await expect(root.getByText(en["common.loading"])).toHaveCount(0);
    await expect(alert).toHaveCount(0);
    await expect(rowsOf(page)).toHaveCount(1);
  });

  test("does not wait for the list to reload before it is ready for the next one", async ({
    page,
  }) => {
    const state = await open(page, { apps: [CHATGPT, app()] });
    await disconnectButtons(page).first().click();
    const { wait, release } = gate();
    state.holdList = wait;
    const reads = state.listReads;
    await confirmDisconnect(page).click();
    await expect.poll(() => state.listReads).toBe(reads + 1);
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(heading(page)).toBeFocused();

    // Open the next dialog while the reload still hangs: focus stays in it.
    await disconnectButtons(page).first().click();
    const cancel = dialog(page).getByRole("button", { name: en["common.cancel"] });
    await expect(cancel).toBeFocused();
    release();
    await expect.poll(() => state.listAnswers).toBe(reads + 1);
    await expect(cancel).toBeFocused();
  });

  const failures: [string, Answer][] = [
    ["a server error", { status: 500, json: {} }],
    // Not "already gone": the route is off, so nothing was disconnected.
    ["a dark route", dark("DELETE", "/api/mcp-oauth/grants/g-claude")],
  ];
  for (const [what, disconnectOverride] of failures) {
    test(`keeps the app, says so, and stays on its button when it fails: ${what}`, async ({
      page,
    }) => {
      await open(page, { disconnectOverride, apps: [app()] });
      const button = disconnectButtons(page).first();
      await button.click();
      await confirmDisconnect(page).click();
      await expect(
        page.getByText(filled("settings.connectedApps.error.disconnect", "Claude")),
      ).toBeVisible();
      await expect(rowsOf(page).getByText("Claude", { exact: true })).toBeVisible();
      await expect(button).toBeFocused();
      await expect(button).not.toHaveAttribute("aria-disabled");
    });
  }

  test("never brings a disconnected app back, or sounds unsure about it, when the reload fails", async ({
    page,
  }) => {
    const state = await open(page, { apps: [app(), CHATGPT] });
    await disconnectButtons(page).first().click();
    state.listOverride = { status: 500, json: {} };
    await confirmDisconnect(page).click();
    const root = section(page);
    await expect(root.getByText(en["settings.connectedApps.error.refreshTitle"])).toBeVisible();
    await expect(root.getByText(en["settings.connectedApps.error.refresh"])).toBeVisible();
    await expect(root.getByText(en["settings.connectedApps.error.load"])).toHaveCount(0);
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(rowsOf(page).getByText("ChatGPT", { exact: true })).toBeVisible();
  });
});

test.describe("what an app did", () => {
  const activity = [
    {
      tool: "mark_read",
      outcome: "ok",
      reason: null,
      targetId: "m-secret-id",
      createdAt: "2026-12-02T01:00:00.000Z",
    },
    {
      tool: "create_draft",
      outcome: "refused",
      reason: "permission_denied",
      targetId: null,
      createdAt: "2026-12-02T00:59:00.000Z",
    },
  ];
  const writer = { writeTools: true, apps: [app({ permission: "read_write" })] };

  test("opens under its app, and talks about the app, not a key", async ({ page }) => {
    await open(page, { ...writer, activity: { "g-claude": activity } });
    const toggle = activityToggles(page);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const row = rowsOf(page).first();
    await expect(row.getByText(en["settings.apiKeys.activity.tool.mark_read"])).toBeVisible();
    await expect(row.getByText(en["settings.connectedApps.notAllowed"])).toBeVisible();
    await expect(
      row.getByText(en["settings.apiKeys.activity.reason.permission_denied"]),
    ).toHaveCount(0);
    await expect(row.getByText("m-secret-id")).toHaveCount(0);
    // 01:00 UTC in the account's time zone, like the dates above it.
    await expect(row.locator("time").first()).toContainText(/10:00\sAM/);
  });

  test("tells a screen reader it is loading, then how many actions it found", async ({ page }) => {
    const { wait, release } = gate();
    await open(page, { ...writer, activity: { "g-claude": activity }, holdActivity: wait });
    await watchStatusRegions(page);
    await activityToggles(page).click();
    const status = rowsOf(page).first().getByRole("status");
    await expect(status).toHaveText(en["settings.apiKeys.activity.loading"]);
    expect(await statusRegionsWhenNew(page)).toEqual([{ firstFrame: "", after50ms: "" }]);
    // aria-busy lets a screen reader hold back what the region says while it is set.
    await expect(status).not.toHaveAttribute("aria-busy");
    release();
    await expect(status).toHaveText(
      en["settings.apiKeys.activity.loaded"].replace("{count}", String(activity.length)),
    );
    await expect(status).not.toHaveAttribute("aria-busy");
  });

  test("says what it found as a change to its status region, even when the answer is fast", async ({
    page,
  }) => {
    await open(page, { ...writer, activity: { "g-claude": activity } });
    // page.route answers a frame or more after the request; a fast network can
    // answer before the region has settled. Answer from the page itself, and
    // note what the region says when the rows arrive, and whether it had said
    // anything before: the result must never be the first thing it says.
    await page.evaluate((body) => {
      const network = window.fetch.bind(window);
      window.fetch = (input, init) =>
        /\/api\/mcp-oauth\/grants\/[^/]+\/activity$/.test(String(input))
          ? Promise.resolve(Response.json({ activity: body }))
          : network(input, init);
      let saidBefore = false;
      const observer = new MutationObserver(() => {
        const group = document.querySelector('[role="group"][aria-label*="Claude"]');
        const text = group?.querySelector('[role="status"]')?.textContent ?? "";
        if (!group?.querySelector("ul")) {
          saidBefore ||= text !== "";
          return;
        }
        observer.disconnect();
        Object.assign(window, { statusWhenRowsArrive: { text, saidBefore } });
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }, activity);
    await watchStatusRegions(page);
    await activityToggles(page).click();
    const status = rowsOf(page).first().getByRole("status");
    await expect(status).toHaveText(
      en["settings.apiKeys.activity.loaded"].replace("{count}", String(activity.length)),
    );
    const whenRows = await page.evaluate(
      () =>
        (window as { statusWhenRowsArrive?: { text: string; saidBefore: boolean } })
          .statusWhenRowsArrive,
    );
    expect(whenRows?.text === "" || whenRows?.saidBefore, JSON.stringify(whenRows)).toBe(true);
    expect(await statusRegionsWhenNew(page)).toEqual([{ firstFrame: "", after50ms: "" }]);
  });

  test("is an error when it cannot be read, never 'no activity', and Retry keeps focus", async ({
    page,
  }) => {
    const state = await open(page, {
      ...writer,
      activity: { "g-claude": activity },
      activityOverride: { status: 404, json: {} },
    });
    await activityToggles(page).click();
    const row = rowsOf(page).first();
    await expect(row.getByText(en["settings.apiKeys.activity.loadFailed"])).toBeVisible();
    await expect(row.getByText(en["settings.apiKeys.activity.empty"])).toHaveCount(0);

    state.activityOverride = null;
    await row.getByRole("button", { name: en["settings.apiKeys.activity.retry"] }).click();
    await expect(row.getByText(en["settings.apiKeys.activity.tool.mark_read"])).toBeVisible();
    // Named after its app: several panels can be open at once.
    await expect(row.getByRole("group", { name: /Agent activity for Claude/ })).toBeFocused();
  });

  test("is offered only for an app that can write, while write tools are on", async ({ page }) => {
    await open(page, {
      writeTools: true,
      apps: [app({ id: "g-rw", permission: "read_write" }), app({ id: "g-r" })],
    });
    await expect(rowsOf(page)).toHaveCount(2);
    await expect(activityToggles(page)).toHaveCount(1);
  });

  test("is not offered while write tools are off", async ({ page }) => {
    await open(page, { ...writer, writeTools: false });
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(activityToggles(page)).toHaveCount(0);
  });
});

test.describe("on a small phone", () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });

  for (const language of Object.keys(LOCALES) as LocaleCode[]) {
    test(`${language}: no sideways scroll, 44px controls, and names that match what they show`, async ({
      page,
    }, info) => {
      await open(page, {
        language,
        writeTools: true,
        apps: [app({ permission: "read_write" }), app({ id: "g-2", name: "ChatGPT" })],
      });
      const root = section(page, language);
      await expect(root.getByRole("listitem")).toHaveCount(2);
      const controls = await root.getByRole("button").all();
      expect(controls).toHaveLength(3);
      for (const control of controls) {
        const name = (await control.getAttribute("aria-label")) ?? "";
        const box = await control.boundingBox();
        expect(box?.height ?? 0, `${name} height`).toBeGreaterThanOrEqual(44);
        expect(box?.width ?? 0, `${name} width`).toBeGreaterThanOrEqual(44);
        // WCAG 2.5.3, so that a person can say what they see.
        const visible = (await control.innerText()).replace(/[▾▸]/g, "").trim();
        expect(name).toContain(visible);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await root.screenshot({ path: info.outputPath(`connected-apps-${language}.png`) });
    });
  }
});
