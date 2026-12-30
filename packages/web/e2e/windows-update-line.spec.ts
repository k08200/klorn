/**
 * The Update line of the installed Windows app: it shows only in an older app
 * and only for our own feed, opens only our own release, and Later hides it.
 * WIN_UPDATE_SHOTS_DIR saves screenshots.
 */
import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  type Lang,
  listMail,
  mailbox,
  settle,
  signIn,
  type Theme,
  test,
} from "./support/mail-cleanup";

const SHOTS = process.env.WIN_UPDATE_SHOTS_DIR ?? null;
const V3 = { ...FLAGS_ON, shellV3: true, mailV3: true } as unknown as typeof FLAGS_ON;
const URL_041 =
  "https://github.com/k08200/klorn/releases/download/desktop-win-v0.4.1/Klorn-windows-setup-0.4.1.exe";
const FEED = { version: "0.4.1", platforms: { "windows-x86_64": { url: URL_041 } } };

interface App {
  /** 0.4.0 and later name their version on the bridge; 0.3.0 only through Tauri. */
  bridge?: string;
  tauri?: string;
  role?: string;
}

async function open(
  page: Page,
  app: App | null,
  feed: { status?: number; contentType?: string; body: string },
  look: { lang?: Lang; theme?: Theme; flags?: typeof FLAGS_ON } = {},
) {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.route("**/desktop-win/latest.json", (route) =>
    route.fulfill({ contentType: "application/json", ...feed }),
  );
  if (app) {
    await page.addInitScript(({ bridge, tauri, role = "main" }) => {
      const calls: unknown[] = [];
      const invoke = (cmd: string, args: unknown) => {
        calls.push([cmd, args]);
        if (cmd === "plugin:app|version") return Promise.resolve(tauri);
        if (cmd === "plugin:autostart|is_enabled") return Promise.resolve(true);
        return Promise.resolve(null);
      };
      Object.assign(window, { __shellCalls: calls, __TAURI_INTERNALS__: { invoke } });
      if (bridge) Object.assign(window, { __klornShell: { version: bridge, role } });
    }, app);
  }
  const rows = ["Contract: 30 or 45 days?", "Visit on Friday", "Notes from Tuesday"];
  await signIn(page, {
    flags: look.flags ?? V3,
    lang: look.lang,
    theme: look.theme,
    lane: "INFO",
    handler: mailbox(rows.map((subject, i) => listMail(`e-${i}`, subject))).handler,
  });
  await page.goto("/email");
  await expect(page.getByText("Visit on Friday").first()).toBeVisible();
  await settle(page);
}

const line = (page: Page) => page.getByTestId("windows-update-line");
const opened = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __shellCalls: [string, { url?: string }][] }).__shellCalls
      .filter(([cmd]) => cmd === "plugin:opener|open_url")
      .map(([, args]) => args.url),
  );
const json = (value: unknown) => ({ body: JSON.stringify(value) });

for (const [name, app] of [
  ["0.4.0", { bridge: "0.4.0" }],
  ["0.3.0", { tauri: "0.3.0" }],
] as const) {
  test(`${name} is offered the release and opens only our installer`, async ({ page }) => {
    await open(page, app, json(FEED));
    await expect(line(page)).toContainText("Klorn 0.4.1 is ready.");
    await expect(line(page)).toContainText("Windows may warn about it");
    expect(await opened(page)).toEqual([]);
    await line(page).getByRole("button", { name: "Update" }).click();
    await expect(line(page)).toContainText("More info, then Run anyway");
    expect(await opened(page)).toEqual([URL_041]);
  });
}

test("an update that did not go through is said at the next start, with the download", async ({
  page,
}) => {
  await open(page, { bridge: "0.4.0" }, json(FEED));
  await line(page).getByRole("button", { name: "Update" }).click();
  await expect(line(page)).toContainText("More info, then Run anyway");
  // The same run of the app: the download may still be on its way.
  await page.reload();
  await expect(line(page)).toContainText("More info, then Run anyway");
  // Started again and still 0.4.0.
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(line(page)).toContainText("Klorn 0.4.1 is not installed yet.");
  await line(page).getByRole("button", { name: "Download again" }).click();
  expect(await opened(page)).toEqual([URL_041]);
  await expect(line(page)).toContainText("More info, then Run anyway");
});

test("the older layout shows it too", async ({ page }) => {
  await open(page, { bridge: "0.4.0" }, json(FEED), { flags: FLAGS_ON });
  await expect(line(page)).toBeVisible();
});

test("Later hides it, also after a reload", async ({ page }) => {
  await open(page, { bridge: "0.4.0" }, json(FEED));
  await line(page).getByRole("button", { name: "Later" }).click();
  await expect(line(page)).toHaveCount(0);
  const read = page.waitForResponse("**/desktop-win/latest.json");
  await page.reload();
  await read;
  await expect(page.getByText("Visit on Friday").first()).toBeVisible();
  await expect(line(page)).toHaveCount(0);
});

for (const [name, app, feed] of [
  ["the newest app", { bridge: "0.4.1" }, json(FEED)],
  ["a pop-out reader", { bridge: "0.4.0", role: "popout" }, json(FEED)],
  ["no feed", { bridge: "0.4.0" }, { status: 404, body: "{}" }],
  [
    "a page in place of the feed",
    { bridge: "0.4.0" },
    { contentType: "text/html", body: "<!DOCTYPE html><title>Klorn</title>" },
  ],
  [
    "another address in the feed",
    { bridge: "0.4.0" },
    json({ ...FEED, platforms: { "windows-x86_64": { url: "https://example.com/a.exe" } } }),
  ],
] as const) {
  test(`${name}: no line`, async ({ page, consoleGuard }) => {
    if (name === "no feed") consoleGuard.allow(/status of 404/);
    const read = page.waitForResponse("**/desktop-win/latest.json");
    await open(page, app, feed);
    await read;
    await expect(line(page)).toHaveCount(0);
  });
}

test("a browser never asks for the feed", async ({ page }) => {
  let asked = 0;
  page.on("request", (request) => {
    if (request.url().includes("/desktop-win/")) asked++;
  });
  await open(page, null, json(FEED));
  await expect(line(page)).toHaveCount(0);
  expect(asked).toBe(0);
});

for (const [lang, theme] of [
  ["en", "light"],
  ["ko", "light"],
  ["ko", "dark"],
  ["zh", "light"],
] as const) {
  test(`picture ${lang} ${theme}`, async ({ page }) => {
    test.skip(!SHOTS, "pictures only");
    await open(page, { bridge: "0.4.0" }, json(FEED), { lang, theme });
    await expect(line(page)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/line-${lang}-${theme}.png` });
  });
}
