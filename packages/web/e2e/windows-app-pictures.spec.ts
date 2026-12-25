/**
 * Trial branch only. The real Windows app (Klorn exe, its own default
 * settings, its own bridge) on a CI runner, showing this branch's web build
 * with made-up mail. WebView2 is reached over its debugging port; every request
 * is answered here and no host name resolves, so nothing real is contacted.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import {
  type ApiCall,
  FLAGS_ON,
  type Handler,
  listMail,
  mailbox,
  settle,
  signedInUser,
  signIn,
} from "./support/mail-cleanup";

const EXE = process.env.KLORN_EXE ?? "";
const OUT = process.env.KLORN_SHOTS ?? "";
/** A hidden browser instead of the app: tries the made-up mail, no window, no Windows calls. */
const HIDDEN = process.env.KLORN_HIDDEN_BROWSER ?? "";
const WEB = process.env.KLORN_WEB ?? "http://localhost:8001";
const HELP = process.env.KLORN_HELP ?? "";
const ARGUMENTS =
  '--remote-debugging-port=9333 --remote-allow-origins=* --host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1"';
const FILE = join(process.env.APPDATA ?? "", "ai.klorn.desktop.win", "shell-settings.json");
const FILE_040 =
  '{"quickAskEnabled":false,"quickAskShortcut":"Ctrl+Alt+K","windowChrome":"system","toastActions":false,"trayUpNext":true}';

/** Klorn's bar, chosen in Settings. */
const OWN = '{"windowChrome":"custom","windowChromeChosen":true}';

// Each stands alone: one that fails must not hide the rest.
test.describe.configure({ mode: "default", retries: 0, timeout: 150_000 });
test.skip(!EXE && !HIDDEN, "CI trial only");

const V3 = {
  ...FLAGS_ON,
  mailSpamActions: false,
  shellV3: true,
  mailV3: true,
  calendarV2: true,
  chatPanelV2: true,
  composeV2: true,
} as unknown as typeof FLAGS_ON;

const PEOPLE = [
  [
    "Dana Lee",
    "dana@example.com",
    "Contract: 30 or 45 days?",
    "Could you confirm the payment term today?",
    "PUSH",
  ],
  ["Sam Ortiz", "sam@example.com", "Visit on Friday", "Does 10:00 still work for you?", "MEETING"],
  [
    "Mina Park",
    "mina@example.com",
    "Draft of the brochure",
    "The second page needs your eye.",
    "QUEUE",
  ],
  [
    "Northwind Billing",
    "billing@example.com",
    "Invoice 1042",
    "Due at the end of the month.",
    "QUEUE",
  ],
  ["Leo Brandt", "leo@example.com", "Notes from Tuesday", "Three points to agree on.", "INFO"],
  ["Rail Tickets", "tickets@example.com", "Your booking", "Coach 4, seat 32.", "INFO"],
] as const;
const ROWS = Array.from({ length: 18 }, (_, i) => {
  const [name, address, subject, snippet, tier] = PEOPLE[i % PEOPLE.length];
  return listMail(`e-${i + 1}`, subject, {
    tier,
    from: `${name} <${address}>`,
    senderEmail: address,
    snippet,
    isRead: i % 3 !== 0,
    date: new Date(Date.now() - (i * 47 + 5) * 60_000).toISOString(),
  });
});
const OPEN_MAIL = {
  ...ROWS[0],
  threadId: null,
  cc: null,
  body: "Hello,\n\nwe can sign this week. One point is open: 30 or 45 days for the payment?\n\nCould you confirm the term today?\n\nDana",
  summary: "Dana can sign this week and asks whether payment is due in 30 or 45 days.",
  keyPoints: ["Payment term: 30 or 45 days", "Answer wanted today"],
  renderHtml: null,
  unsubscribe: null,
  attachments: [],
};

/** A row of Home, as a server without PEOPLE_HOME sends it (the default). */
const need = (id: string, title: string, why: string) => ({
  id: `pushMail:${id}`,
  kind: "pushMail",
  sourceId: id,
  title,
  why,
  inboxAccountId: null,
  inboxLabel: null,
  primaryAction: "reply",
  href: `/email/${id}`,
  at: new Date(Date.now() - 60_000).toISOString(),
  overdue: false,
});

function api(): Handler {
  const mail = mailbox(ROWS).handler;
  return (call: ApiCall) => {
    const fixed: Record<string, unknown> = {
      "/api/today/needs-you": {
        needsYouCount: 2,
        items: [
          need("e-1", "Contract: 30 or 45 days?", "Asks for an answer today"),
          need("e-2", "Visit on Friday", "Asks for a time"),
        ],
        incomplete: [],
        generatedAt: new Date().toISOString(),
      },
      "/api/calendar": { events: [] },
      "/api/calendar/calendars": { accounts: [], defaultRef: null },
      "/api/calendar/next": { now: new Date().toISOString(), timeZone: "UTC", events: [] },
      "/api/chat/features": { panelV2: true, steps: true, sources: true, draftEdit: true },
      "/api/briefing/status": {
        automation: { enabled: false, time: "08:00", timezone: "UTC" },
        today: { status: "missing", note: null },
      },
      "/api/notifications": { notifications: [], unread: 0 },
      "/api/email/e-1": OPEN_MAIL,
      "/api/email/e-1/next": { next: null },
      "/api/email/e-1/reader-context": {
        tier: "PUSH",
        tierReason: "Asks for an answer today",
        linkedInboxAccountId: null,
        firstContact: false,
        repliedCount: null,
        senderLabel: null,
        newerId: null,
        olderId: "e-2",
      },
    };
    if (call.method === "GET" && call.path in fixed) return { body: fixed[call.path] };
    return mail(call);
  };
}

const help = (...args: string[]) =>
  HIDDEN
    ? ""
    : execFileSync("pwsh", ["-NoProfile", "-File", HELP, ...args], { encoding: "utf8" }).trim();
const shot = (name: string) => console.log(`note ${name}: ${help("shot", `${OUT}/${name}.png`)}`);

test.beforeAll(() => console.log(`note screen: ${help("resolution", "1920", "1080")}`));

let browser: Browser | null = null;
/** What wry passes on its own (the runtime takes one set or the other). */
const DEFAULTS =
  "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";
const stop = async () => {
  await browser?.close().catch(() => {});
  browser = null;
  if (HIDDEN) return;
  spawnSync("taskkill", ["/F", "/T", "/IM", "klorn-desktop-win.exe"]);
  await new Promise((done) => setTimeout(done, 2500));
};
test.afterEach(stop);

/** Start Klorn the way a person does: no override of its settings. */
async function start(settings: string | null): Promise<Page> {
  if (HIDDEN) {
    browser = await chromium.launch({ executablePath: HIDDEN });
    return prepare(
      await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage(),
    );
  }
  if (settings === null) rmSync(FILE, { force: true });
  else {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, settings);
  }
  if (!process.env.GITHUB_ACTIONS) throw new Error("deletes the app's data: CI runners only");
  // Nothing kept from an earlier start, and no host name resolves from the
  // first request on: the app must not open the real page even once.
  rmSync(join(process.env.LOCALAPPDATA ?? "", "ai.klorn.desktop.win"), {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 1000,
  });
  spawn(EXE, [], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, KLORN_TRIAL_ARGS: `${DEFAULTS} ${ARGUMENTS}` },
  }).unref();
  for (let i = 0; !browser && i < 30; i++) {
    await new Promise((done) => setTimeout(done, 1000));
    browser = await chromium.connectOverCDP("http://127.0.0.1:9333").catch(() => null);
  }
  if (!browser) throw new Error("the app cannot be reached");
  let page: Page | undefined;
  for (let i = 0; !page && i < 20; i++) {
    page = (browser as Browser).contexts()[0]?.pages()[0];
    if (!page) await new Promise((done) => setTimeout(done, 500));
  }
  if (!page) throw new Error("the app shows no page");
  return prepare(page);
}

/** Made-up mail and this branch's web build, under the app's real address. */
async function prepare(page: Page): Promise<Page> {
  page.on(
    "console",
    (m) => m.type() === "error" && console.log(`note console: ${m.text().slice(0, 300)}`),
  );
  page.on("pageerror", (e) => console.log(`note page error: ${e.message.slice(0, 300)}`));
  page.on("requestfailed", (q) =>
    console.log(
      `note not answered: ${q.method()} ${q.url().slice(0, 160)} ${q.failure()?.errorText}`,
    ),
  );
  await page.routeWebSocket(/\/ws(\?|$)/, () => {});
  await page.route("https://app.klorn.ai/**", async (route) => {
    const url = new URL(route.request().url());
    // Asked by a page that is gone by now: nobody waits for the answer.
    const response = await route
      .fetch({ url: `${WEB}${url.pathname}${url.search}` })
      .catch(() => null);
    if (response) await route.fulfill({ response }).catch(() => {});
  });
  await signIn(page, { flags: V3, handler: api(), lane: "PUSH" });
  // The theme is Windows', as for anyone who never opened Appearance.
  await page.addInitScript(() => localStorage.removeItem("klorn-theme"));
  return page;
}

async function go(page: Page, path: string, text: string) {
  // The app's own first load, which finds no host here, can still be ending.
  const url = `https://app.klorn.ai${path}`;
  await page.goto(url).catch(async () => {
    await page.waitForTimeout(3000);
    await page.goto(url);
  });
  await expect(page.getByText(text).first())
    .toBeVisible({ timeout: 30_000 })
    .catch(async (err) => {
      const seen = await page.evaluate(
        () => `${location.href} | ${document.body.innerText.slice(0, 700)}`,
      );
      console.log(`note instead: ${seen.replace(/\s+/g, " ")}`);
      throw err;
    });
  await settle(page);
}

/** The question of the very first start lies over the page until it is answered. */
async function answerFirstQuestion(page: Page, picture?: string) {
  const no = page.getByRole("button", { name: "Not now" });
  await no.waitFor({ timeout: 8000 }).catch(() => console.log("note no first question"));
  if (!(await no.isVisible())) return;
  if (picture) shot(picture);
  await no.click();
  await expect(no).toBeHidden();
}

const bar = (page: Page) => page.locator("#klorn-titlebar");

async function tour(page: Page, prefix: string) {
  await go(page, "/today", "Contract: 30 or 45 days?");
  await answerFirstQuestion(page, `${prefix}-0-first-question`);
  shot(`${prefix}-1-home`);
  await go(page, "/email", "Notes from Tuesday");
  shot(`${prefix}-2-mail`);
  await go(page, "/email/e-1", "we can sign this week");
  shot(`${prefix}-3-open-mail`);
  await page.keyboard.press("Control+j");
  await settle(page);
  shot(`${prefix}-4-assistant`);
  await go(page, "/settings/app", "Klorn's title bar");
  await page.getByText("Klorn's title bar").first().scrollIntoViewIfNeeded();
  shot(`${prefix}-5-settings`);
}

for (const [name, settings] of [
  ["fresh", null],
  ["from-0.4.0", FILE_040],
  ["own-bar", OWN],
] as const) {
  test(`${name}, light`, async () => {
    help("dark", "0");
    help("scale", "100");
    const page = await start(settings);
    await go(page, "/today", "Contract: 30 or 45 days?");
    await expect(bar(page)).toHaveCount(settings === OWN ? 1 : 0);
    if (settings === FILE_040) {
      await answerFirstQuestion(page, `${name}-light-0-first-question`);
      return shot(`${name}-light-1-home`);
    }
    await tour(page, `${name}-light`);
  });
}

test("the search in the bar takes typing and Escape", async () => {
  const page = await start(OWN);
  await go(page, "/email", "Notes from Tuesday");
  await answerFirstQuestion(page);
  const box = await bar(page)
    .getByRole("button", { name: /search/i })
    .boundingBox();
  if (!box) throw new Error("no search in the bar");
  console.log(
    `note search: ${help("click", String(box.x + box.width / 2), String(box.y + box.height / 2))}`,
  );
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("combobox") });
  await expect(dialog).toBeVisible();
  // Real keys through Windows, not through the page.
  help("type", "contract");
  await expect(dialog.getByRole("combobox").or(dialog.getByRole("textbox")).first()).toHaveValue(
    "contract",
  );
  await settle(page);
  shot("fresh-light-6-dialog");
  help("keys", "{ESC}");
  await expect(dialog).toBeHidden();
});

test("a narrow window", async () => {
  const page = await start(OWN);
  help("size", "760", "620");
  await go(page, "/email", "Notes from Tuesday");
  await answerFirstQuestion(page);
  shot("narrow-760-mail");
  help("size", "480", "620");
  await settle(page);
  shot("narrow-480-mail");
  await expect(bar(page)).toBeVisible();
});

test("dark", async () => {
  help("dark", "1");
  const page = await start(OWN);
  await tour(page, "fresh-dark");
  help("dark", "0");
});

for (const percent of [125, 150]) {
  test(`${percent} % scaling`, async () => {
    const said = help("scale", String(percent));
    console.log(`note scaling: ${said}`);
    const page = await start(OWN);
    await go(page, "/email", "Notes from Tuesday");
    await answerFirstQuestion(page);
    const ratio = await page.evaluate(() => devicePixelRatio);
    console.log(`note page ratio ${ratio}`);
    shot(`scale-${Math.round(ratio * 100)}-mail`);
    console.log(`note maximize: ${help("under-maximize")}`);
    help("scale", "100");
    expect(ratio).toBe(percent / 100);
  });
}

test("Settings goes back to the Windows title bar, and it stays", async () => {
  let page = await start(OWN);
  await go(page, "/settings/app", "Klorn's title bar");
  await answerFirstQuestion(page);
  await page.getByRole("switch", { name: "Klorn's title bar" }).click();
  await expect(page.getByText(/next time Klorn starts/)).toBeVisible();
  shot("back-1-chosen");
  await expect.poll(() => existsSync(FILE)).toBe(true);
  await stop();
  const saved = readFileSync(FILE, "utf8");
  console.log(`note saved: ${saved.replace(/\s+/g, " ")}`);
  for (const round of [1, 2]) {
    page = await start(saved);
    await go(page, "/email", "Notes from Tuesday");
    await answerFirstQuestion(page);
    await expect(bar(page)).toHaveCount(0);
    if (round === 1) shot("back-2-windows-bar");
    await stop();
  }
});

test("high contrast", async () => {
  help("contrast", "1");
  try {
    const page = await start(OWN);
    await go(page, "/email", "Notes from Tuesday");
    await answerFirstQuestion(page);
    await expect(bar(page)).toHaveCount(0);
    shot("high-contrast-mail");
  } finally {
    help("contrast", "0");
  }
});

test("the page follows Windows' dark mode while Klorn runs", async () => {
  help("dark", "0");
  const page = await start(OWN);
  await go(page, "/email", "Notes from Tuesday");
  await answerFirstQuestion(page);
  try {
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    help("dark", "1");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(bar(page)).toHaveCSS("background-color", "rgb(32, 32, 32)");
    shot("dark-while-running");
  } finally {
    help("dark", "0");
  }
});

// The API answers with a signed link to the storage, another site. The storage
// knows no session: it is asked by whatever opens the link.
test("a file downloads for real", async () => {
  const name = `klorn-made-up-${Date.now()}.txt`;
  let asked = 0;
  let session = false;
  const storage = createServer((request, response) => {
    if (!request.url?.startsWith("/signed/")) {
      response.writeHead(404).end();
      return;
    }
    asked++;
    session ||= Boolean(request.headers.cookie ?? request.headers.authorization);
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${name}"`,
    });
    response.end("made-up file");
  });
  await new Promise<void>((done) => storage.listen(0, "127.0.0.1", done));
  const link = `http://127.0.0.1:${(storage.address() as AddressInfo).port}/signed/x`;
  const file = {
    id: "f-1",
    provider: "KLORN",
    sourceKey: "klorn",
    externalId: "x-1",
    name,
    mimeType: "text/plain",
    isFolder: false,
    sizeBytes: 12,
    parentExternalId: null,
    modifiedAt: new Date().toISOString(),
    webUrl: null,
  };
  try {
    const page = await start(OWN);
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({ json: { user: { ...signedInUser(V3), files: true } } }),
    );
    await page.route("**/api/drive/files**", (route) =>
      route.fulfill({
        json: route.request().url().includes("/download")
          ? { url: link, expiresInSeconds: 300 }
          : { files: [file], nextCursor: null },
      }),
    );
    await go(page, "/files", name);
    await answerFirstQuestion(page);
    await page.getByRole("button", { name: new RegExp(name) }).click();
    const saved = join(process.env.USERPROFILE ?? "", "Downloads", name);
    await expect.poll(() => existsSync(saved), { timeout: 40_000 }).toBe(true);
    await expect.poll(() => readFileSync(saved, "utf8")).toBe("made-up file");
    expect(page.url()).toBe("https://app.klorn.ai/files");
    await expect(bar(page)).toBeVisible();
  } finally {
    console.log(`note storage asked ${asked} times, with a session: ${session}`);
    help("screen", `${OUT}/download.png`);
    storage.close();
    for (const image of ["msedge.exe", "chrome.exe"])
      spawnSync("taskkill", ["/F", "/T", "/IM", image]);
  }
});

test("a sign-in with Naver stays in the window and comes back signed in", async () => {
  const page = await start(OWN);
  let signedIn = false;
  await page.addInitScript(() => {
    if (sessionStorage.getItem("signed-out-once")) return;
    sessionStorage.setItem("signed-out-once", "1");
    localStorage.removeItem("klorn-token");
  });
  await page.route("**/api/auth/me", (route) =>
    signedIn
      ? route.fulfill({ json: { user: signedInUser(V3) } })
      : route.fulfill({ status: 401, json: { error: "signed out" } }),
  );
  await page.route("**/api/auth/providers", (route) =>
    route.fulfill({ json: { providers: [{ id: "google" }, { id: "naver" }] } }),
  );
  await page.route("**/api/auth/naver/login**", (route) =>
    route.fulfill({ status: 302, headers: { location: "https://nid.example.com/login" } }),
  );
  await page.route("https://nid.example.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<h1>Made-up provider</h1><a href="https://app.klorn.ai/auth/callback?code=made-up">Agree</a>',
    }),
  );
  await page.route("**/api/auth/exchange-code", (route) => {
    signedIn = true;
    return route.fulfill({ json: { token: "test-token" } });
  });
  await page.goto("https://app.klorn.ai/login").catch(() => {});
  await page.getByRole("link", { name: /naver/i }).click();
  await expect(page.getByRole("heading", { name: "Made-up provider" })).toBeVisible();
  // That page has no bar of Klorn's: Windows' own is there instead.
  await expect.poll(() => Number(help("caption")), { timeout: 15_000 }).toBeGreaterThan(20);
  shot("sign-in-elsewhere");
  await page.getByRole("link", { name: "Agree" }).click();
  await expect(page).toHaveURL(/app\.klorn\.ai\/(today|email|inbox)/, { timeout: 30_000 });
  await expect(bar(page)).toBeVisible();
  await expect.poll(() => Number(help("caption")), { timeout: 15_000 }).toBeLessThan(5);
});
