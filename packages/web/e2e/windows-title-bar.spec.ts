/**
 * The Windows app's own title bar (apps/desktop-win, bridge.js) over the real
 * pages, every API call mocked: 48px at the top belong to the bar. No page may
 * put something there or scroll the window because of it, and its buttons stay
 * exactly where the shell's native overlay expects them (chrome.rs).
 * WIN_BAR_SHOTS_DIR saves screenshots.
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import {
  type ApiCall,
  expect,
  FLAGS_ON,
  type Handler,
  listMail,
  mailbox,
  settle,
  signIn,
  type Theme,
  test,
} from "./support/mail-cleanup";

// A scrollbar beside the bar is one of the faults this looks for.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const SHOTS = process.env.WIN_BAR_SHOTS_DIR ?? null;
const BRIDGE = readFileSync(
  new URL("../../../apps/desktop-win/src-tauri/src/bridge.js", import.meta.url),
  "utf8",
)
  .trimEnd()
  .replace(/;$/, "");
const BAR = 48;
const CAPTION = 46;

const V3 = {
  ...FLAGS_ON,
  mailSpamActions: false,
  shellV3: true,
  mailV3: true,
  calendarV2: true,
  chatPanelV2: true,
  composeV2: true,
} as unknown as typeof FLAGS_ON;

const ROWS = Array.from({ length: 24 }, (_, i) =>
  listMail(`e-${i + 1}`, `Mail subject number ${i + 1}`, {
    tier: "PUSH",
    from: `Sender ${i + 1} <s${i + 1}@example.com>`,
    snippet: "A preview line for this mail",
    isRead: i % 3 !== 0,
  }),
);

<<<<<<< HEAD
function api(): Handler {
  const mail = mailbox(ROWS).handler;
  return (call: ApiCall) => {
    if (call.path === "/api/today/needs-you") return { body: { needsYouCount: 0, items: [] } };
=======
const OPEN_MAIL = {
  ...ROWS[0],
  threadId: null,
  cc: null,
  body: "The first line of the mail itself.",
  summary: "The sender confirms the visit on Friday.",
  keyPoints: ["Friday at 10:00"],
  renderHtml: null,
  unsubscribe: null,
  attachments: [],
};

const READER_CONTEXT = {
  tier: "PUSH",
  tierReason: "Asks for an answer today",
  linkedInboxAccountId: null,
  firstContact: false,
  repliedCount: null,
  senderLabel: null,
  newerId: null,
  olderId: null,
};

function api(): Handler {
  const mail = mailbox(ROWS).handler;
  return (call: ApiCall) => {
    if (call.path === "/api/today/needs-you")
      return { body: { needsYouCount: 0, items: [], incomplete: [], generatedAt: "" } };
>>>>>>> feat/win-own-title-bar
    if (call.path === "/api/calendar" && call.method === "GET") return { body: { events: [] } };
    if (call.path === "/api/calendar/calendars")
      return { body: { accounts: [], defaultRef: null } };
    if (call.path === "/api/calendar/next")
      return { body: { now: new Date().toISOString(), timeZone: "UTC", events: [] } };
    if (call.path === "/api/chat/features")
      return { body: { panelV2: true, steps: true, sources: true, draftEdit: true } };
<<<<<<< HEAD
=======
    if (call.path === "/api/briefing/status")
      return {
        body: {
          automation: { enabled: false, time: "08:00", timezone: "UTC" },
          today: { status: "missing", note: null },
        },
      };
    if (call.path === "/api/notifications") return { body: { notifications: [], unread: 0 } };
    if (call.path === "/api/email/e-1" && call.method === "GET") return { body: OPEN_MAIL };
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    if (call.path === "/api/email/e-1/reader-context") return { body: READER_CONTEXT };
>>>>>>> feat/win-own-title-bar
    return mail(call);
  };
}

/** What bridge.rs calls the script with; its own test pins these fields. */
const config = (origin: string, chrome: "custom" | "system") => ({
  version: "0.0.0",
  role: "main",
  appOrigin: origin,
  apiOrigin: origin,
  chrome,
  ownBar: true,
  trayUpNext: false,
  toastActions: false,
  titlebar: {
    height: BAR,
    captionWidth: 46,
    light: "#F3F3F3",
    dark: "#202020",
    search: "Search",
    minimize: "Minimize",
    maximize: "Maximize",
    restore: "Restore",
    close: "Close",
    label: "Title bar",
  },
});

type Chrome = "custom" | "system";

async function open(page: Page, path: string, theme: Theme, chrome: Chrome) {
  await page.addInitScript((windowChrome) => {
    const calls: unknown[] = [];
    Object.defineProperty(window, "__shellCalls", { value: calls });
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {
        invoke: (cmd: string, args: unknown) => {
          calls.push([cmd, args]);
          if (cmd === "get_shell_settings") return Promise.resolve({ windowChrome });
          if (cmd === "set_shell_settings") return Promise.resolve({ restartRequired: true });
          if (cmd === "plugin:autostart|is_enabled") return Promise.resolve(true);
          return Promise.resolve(null);
        },
      },
    });
  }, chrome);
  // Same origin as the page, whatever port the test server has.
  await page.addInitScript(
    `${BRIDGE}(Object.assign(${JSON.stringify(config("", chrome))},{appOrigin:location.origin,apiOrigin:location.origin}));`,
  );
<<<<<<< HEAD
  if (path !== "/login") await signIn(page, { flags: V3, handler: api(), lane: "PUSH", theme });
=======
  if (path === "/login") {
    await page.route("**/api/**", (route) => route.fulfill({ json: { providers: [] } }));
  } else {
    await signIn(page, { flags: V3, handler: api(), lane: "PUSH", theme });
  }
>>>>>>> feat/win-own-title-bar
  await page.goto(path);
  await expect(page.locator("main, [role=main]").first()).toBeVisible();
  await settle(page);
}

const PAGES = [
  ["mail", "/email", "Mail subject number 1"],
<<<<<<< HEAD
  ["reader", "/email/e-1", "Mail subject number 1"],
  ["home", "/today", null],
  ["calendar", "/calendar", null],
  ["chat", "/chat", null],
  ["settings", "/settings", null],
=======
  ["reader", "/email/e-1", "The first line of the mail itself."],
  ["home", "/today", null],
  ["calendar", "/calendar", null],
  ["chat", "/chat", null],
  ["settings", "/settings/app", "Klorn's title bar"],
>>>>>>> feat/win-own-title-bar
  ["login", "/login", "Continue with Google"],
] as const;

/** What a person could see or press that the bar covers, and where the bar's buttons are. */
const look = (page: Page) =>
  page.evaluate((bar) => {
    const covered: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
<<<<<<< HEAD
      if (el.closest("#klorn-titlebar,nextjs-portal,.sr-only") || el.childElementCount > 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.top >= bar - 1 || r.bottom <= 1) continue;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
=======
      if (el.closest("#klorn-titlebar,nextjs-portal,.sr-only") || el.childElementCount > 0)
        continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.top >= bar - 1 || r.bottom <= 1) continue;
      // Only what is really there: not what a scrolled list has clipped away.
      const y = (Math.max(r.top, 0) + Math.min(r.bottom, bar)) / 2;
      if (!document.elementsFromPoint(r.left + r.width / 2, y).includes(el)) continue;
>>>>>>> feat/win-own-title-bar
      const text = (el.textContent ?? "").trim().slice(0, 30);
      covered.push(`${el.tagName} "${text}" ${Math.round(r.top)}-${Math.round(r.bottom)}`);
    }
    const right = (sel: string) =>
      window.innerWidth - (document.querySelector(sel)?.getBoundingClientRect().right ?? -1);
    const root = document.documentElement;
    return {
      covered,
      windowScrolls: root.clientWidth !== window.innerWidth || root.scrollTop !== 0,
      close: right("#klorn-titlebar .kt-close"),
      maximize: right("#klorn-titlebar .kt-max"),
    };
  }, BAR);

const CLEAR = { covered: [], windowScrolls: false, close: 0, maximize: CAPTION };

async function shoot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

for (const size of [
  { width: 1200, height: 800 },
  { width: 760, height: 520 },
]) {
  for (const [name, path, text] of PAGES) {
    test(`${name} keeps clear of the title bar at ${size.width}`, async ({ page }) => {
      await page.setViewportSize(size);
      await open(page, path, "light", "custom");
      if (text) await expect(page.getByText(text).first()).toBeVisible();
      await shoot(page, `${name}-${size.width}`);
      expect(await look(page)).toEqual(CLEAR);
    });
  }
}

test("a long page scrolls under the bar, not beside it", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  await open(page, "/login", "light", "custom");
  await page.mouse.move(300, 300);
  await page.mouse.wheel(0, 2000);
  await expect(page.getByRole("link", { name: "Terms", exact: true })).toBeInViewport();
  const { close, maximize, windowScrolls } = await look(page);
  expect({ close, maximize, windowScrolls }).toEqual({
    close: 0,
    maximize: CAPTION,
    windowScrolls: false,
  });
});

test("the bar has the one search and the one bell, and both open", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await open(page, "/email", "light", "custom");
  const bar = page.locator("#klorn-titlebar");
  await expect(page.getByTestId("search-or-ask")).toBeHidden();
  const bell = page.getByRole("button", { name: /notifications/i });
  await expect(bell).toHaveCount(1);
  await expect(bar.getByRole("button", { name: /notifications/i })).toBeVisible();
  await bell.click();
  const panel = page.getByRole("dialog");
  await expect(panel).toBeVisible();
  await shoot(page, "bell");
  const box = await panel.boundingBox();
<<<<<<< HEAD
  expect(box && box.y >= BAR - 8 && box.x >= 0 && box.x + box.width <= 1200).toBe(true);
=======
  expect(box && box.y >= BAR && box.x >= 0 && box.x + box.width <= 1200).toBe(true);
>>>>>>> feat/win-own-title-bar
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: /search/i }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await shoot(page, "palette");
  expect(await look(page)).toEqual(CLEAR);
});

test("the Assistant panel and the shortcut sheet open below the bar", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 640 });
  await open(page, "/email", "light", "custom");
  await page.keyboard.press("Control+j");
  await expect(page.getByTestId("assistant-overlay")).toBeVisible();
  await settle(page);
  await shoot(page, "assistant");
  expect(await look(page)).toEqual(CLEAR);
});

test("the Windows title bar leaves the page as it was", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await open(page, "/email", "light", "system");
  await expect(page.locator("#klorn-titlebar")).toHaveCount(0);
  await expect(page.getByTestId("search-or-ask")).toBeVisible();
<<<<<<< HEAD
  await expect(page.getByTestId("sidebar").getByRole("button", { name: /notifications/i })).toBeVisible();
=======
  await expect(
    page.getByTestId("sidebar").getByRole("button", { name: /notifications/i }),
  ).toBeVisible();
>>>>>>> feat/win-own-title-bar
});

test("Settings goes back to the Windows title bar and says when", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
<<<<<<< HEAD
  await open(page, "/settings?section=keyboard", "light", "custom");
=======
  await open(page, "/settings/app", "light", "custom");
>>>>>>> feat/win-own-title-bar
  const own = page.getByRole("switch", { name: "Klorn's title bar" });
  await expect(own).toBeChecked();
  await own.click();
  await expect(own).not.toBeChecked();
  await expect(page.getByText(/next time Klorn starts/)).toBeVisible();
  await shoot(page, "settings-choice");
<<<<<<< HEAD
  const calls = await page.evaluate(() => (window as unknown as { __shellCalls: unknown[] }).__shellCalls);
=======
  const calls = await page.evaluate(
    () => (window as unknown as { __shellCalls: unknown[] }).__shellCalls,
  );
>>>>>>> feat/win-own-title-bar
  expect(calls).toContainEqual(["set_shell_settings", { patch: { windowChrome: "system" } }]);
});

for (const chrome of ["system", "custom"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`picture ${chrome} ${theme}`, async ({ page }) => {
      test.skip(!SHOTS, "pictures only");
      await page.setViewportSize({ width: 1200, height: 800 });
      await open(page, "/email", theme, chrome);
      await expect(page.getByText("Mail subject number 1").first()).toBeVisible();
      await shoot(page, `picture-${chrome}-${theme}`);
    });
  }
}
