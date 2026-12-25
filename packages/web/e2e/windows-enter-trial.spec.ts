/**
 * Trial branch only: Enter on a sign-in code notification. Made-up digits,
 * which are never printed. The real Windows app (Klorn exe, its own default
 * settings, its own bridge) on a CI runner, showing this branch's web build
 * with made-up mail. WebView2 is reached over its debugging port; every request
 * is answered here and no host name resolves, so nothing real is contacted.
 */
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as http } from "node:http";
import { createServer as https } from "node:https";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  type Browser,
  chromium,
  expect,
  type Page,
  test,
  type WebSocketRoute,
} from "@playwright/test";
import {
  type ApiCall,
  FLAGS_ON,
  type Handler,
  listMail,
  mailbox,
  settle,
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

// Each stands alone: one that fails must not hide the rest.
test.describe.configure({ mode: "default", retries: 0, timeout: 150_000 });
test.setTimeout(240_000);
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
    const asked = /^\/api\/notifications\/desktop-verification-codes\/([\w-]+)(\/enter)?$/.exec(
      call.path,
    );
    if (asked) {
      const mail = codes.get(asked[1]);
      console.log(
        `note asked ${asked[2] ? "where" : "for the code"}: ${mail?.code || (asked[2] && mail?.sites) ? "answered" : "refused"}`,
      );
      if (asked[2]) return mail?.sites ? { body: mail.sites } : { status: 404, body: {} };
      return mail?.code ? { body: { code: mail.code } } : { status: 404, body: {} };
    }
    if (call.method === "GET" && call.path in fixed) return { body: fixed[call.path] };
    return mail(call);
  };
}

/** Not the blocking kind: this process also answers for the server and the test page. */
const help = async (...args: string[]): Promise<string> => {
  if (HIDDEN) return "";
  const run = promisify(execFile)("pwsh", ["-NoProfile", "-File", HELP, ...args], {
    timeout: 90_000,
  });
  // PowerShell waits for the end of an open input.
  run.child.stdin?.end();
  return (await run).stdout.trim();
};

let browser: Browser | null = null;
let socket: WebSocketRoute | null = null;
interface CodeMail {
  /** null: the server says the code is gone. */
  code: string | null;
  sites: { sender: string | null; hosts: string[] } | null;
}
const codes = new Map<string, CodeMail>();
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
  await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
    socket = ws;
    ws.send(
      JSON.stringify({ type: "connected", payload: { clientId: "c1", connectedClients: [] } }),
    );
  });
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
  await page.goto(url).catch(() => page.goto(url));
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

const bar = (page: Page) => page.locator("#klorn-titlebar");

const field = {
  one: '<input id="f" autocomplete="one-time-code" style="font-size:28px">',
  boxes: Array.from(
    { length: 6 },
    () => '<input class="b" maxlength="1" style="font-size:28px;width:40px">',
  ).join(""),
};
/** What each page holds now, by its name: compared, never printed. */
const held = new Map<string, string>();
const PORT = 8090;
const SECURE = 8443;
const serve = (
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/held") {
    held.set(url.searchParams.get("n") ?? "", url.searchParams.get("v") ?? "");
    return res.end();
  }
  const kind = url.searchParams.get("kind") === "boxes" ? "boxes" : "one";
  const name = url.searchParams.get("n") ?? "";
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(`<!doctype html><title>CODEPAGE-${name}-</title><h1>Sign in (test page)</h1>${field[kind]}<script>
const boxes=[...document.querySelectorAll("input")];
boxes.forEach((b,i)=>b.addEventListener("input",()=>{ if(${kind === "boxes"}&&b.value) boxes[i+1]?.focus();
  fetch("/held?n=${name}&v="+boxes.map(x=>x.value).join("")); }));
const f=()=>{ if(!boxes.includes(document.activeElement)) boxes[0].focus(); }; f(); addEventListener("focus",f); setInterval(f,200);
</script>`);
};
const servers: { close(): unknown }[] = [];
test.beforeAll(async () => {
  test.setTimeout(180_000);
  await help("links", EXE);
  await help("dark", "0");
  const dir = process.env.RUNNER_TEMP ?? ".";
  const [key, cert] = [join(dir, "test-key.pem"), join(dir, "test-cert.pem")];
  execFileSync(
    "C:/Program Files/Git/usr/bin/openssl.exe",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=shop.test"],
      ...["-keyout", key, "-out", cert],
    ],
    { stdio: "ignore" },
  );
  servers.push(
    http(serve).listen(PORT, "127.0.0.1"),
    https({ key: readFileSync(key), cert: readFileSync(cert) }, serve).listen(SECURE, "127.0.0.1"),
  );
});
test.afterAll(() => {
  for (const s of servers) s.close();
});

const BROWSERS = {
  chrome: ["C:/Program Files/Google/Chrome/Application/chrome.exe", "chrome.exe", "--incognito"],
  edge: [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "msedge.exe",
    "--inprivate",
  ],
} as const;
type Name = keyof typeof BROWSERS;
let pages = 0;
/** Opens a test page in a real browser of its own profile and puts it in front. */
async function openPage(
  which: Name,
  address: string,
  kind = "one",
  secret = false,
): Promise<string> {
  const name = `p${++pages}`;
  const [exe, , privately] = BROWSERS[which];
  spawn(
    exe,
    [
      `--user-data-dir=${join(process.env.RUNNER_TEMP ?? ".", `profile-${which}-${name}`)}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--new-window",
      "--ignore-certificate-errors",
      "--window-size=900,700",
      `--host-resolver-rules=MAP *:80 127.0.0.1:${PORT}, MAP *:443 127.0.0.1:${SECURE}`,
      ...(secret ? [privately] : []),
      `${address}/?n=${name}&kind=${kind}`,
    ],
    { detached: true, stdio: "ignore" },
  ).unref();
  console.log(`note page ${name}: ${await help("front", `CODEPAGE-${name}-`)}`);
  return name;
}
test.afterEach(() => {
  for (const image of ["chrome.exe", "msedge.exe", "Notepad.exe"])
    spawnSync("taskkill", ["/F", "/T", "/IM", image]);
  codes.clear();
  held.clear();
});

const LISTED = { sender: "shop.test", hosts: ["login.shop.test"] };
const UNKNOWN = { sender: null, hosts: [] };
/** A made-up code mail arrives: the frame the server sends, nothing before it. */
function ring(
  from: string,
  sites: CodeMail["sites"] = UNKNOWN,
  minutes = 9,
): { id: string; receipt: string; code: string; at: number } {
  const id = `m-${randomInt(1e9)}`;
  const receipt = randomUUID();
  const code = String(randomInt(100_000, 1_000_000));
  codes.set(id, { code, sites });
  if (!socket) throw new Error("the page has no connection");
  socket.send(
    JSON.stringify({
      type: "notification",
      payload: {
        id: receipt,
        type: "email",
        title: from,
        message: "Your sign-in code",
        createdAt: new Date().toISOString(),
        alert: "push",
        mail: { emailId: id, title: from, body: "Your sign-in code" },
        codeExpiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
      },
    }),
  );
  return { id, receipt, code, at: Date.now() };
}
const seconds = (since: number) => ((Date.now() - since) / 1000).toFixed(1);
interface Toast {
  texts: string[];
  buttons: string[];
}
async function toast(text: string, wait = 20): Promise<Toast | null> {
  const said = await help("toast", text, String(wait));
  console.log(`note notification "${text}": ${said}`);
  // Refused for this machine's own reason: that proves nothing about the case.
  if (said.includes("administrator")) throw new Error("the app says the window has higher rights");
  return said.startsWith("none") ? null : (JSON.parse(said) as Toast);
}
async function expectToast(text: string): Promise<Toast> {
  const seen = await toast(text);
  if (!seen) await shot2(`missing-${text.slice(0, 12).replace(/\W/g, "-")}`);
  expect(seen, `a notification with "${text}"`).not.toBeNull();
  return seen as Toast;
}
const shot2 = (name: string) => help("screen", `${OUT}/code-${name}.png`);
const press = async (button: string, text: string) =>
  console.log(`note press ${button}: ${await help("press", button, text)}`);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function home(): Promise<Page> {
  console.log(`note before: ${await help("quiet")}`);
  const page = await start(null);
  await go(page, "/today", "Contract: 30 or 45 days?");
  await expect.poll(() => socket !== null).toBe(true);
  return page;
}
const expectTyped = (name: string, code: string) =>
  expect
    .poll(
      () => (held.get(name) === code ? "the code" : held.get(name) ? "something else" : "nothing"),
      { timeout: 15_000 },
    )
    .toBe("the code");
async function expectNothing(name: string) {
  await wait(3000);
  expect(held.get(name) ? "something" : "nothing").toBe("nothing");
}

for (const how of ["straight", "link"]) {
  test(`0 the copy link reaches the app: ${how}`, async () => {
    await home();
    const mail = ring("Case Zero");
    await expectToast("Case Zero");
    const link = `klorn://toast?act=copy&open=/email/${mail.id}&receipt=${mail.receipt}`;
    console.log(
      `note ${how}: ${await (how === "link" ? help("link", link) : help("straight", EXE, link))}`,
    );
    await expect.poll(() => help("clipboard", mail.code), { timeout: 15_000 }).toBe("the code");
  });
}

test("1 the notification offers Enter and Copy code; Copy code copies", async () => {
  await home();
  const mail = ring("Case One");
  const seen = await expectToast("Case One");
  console.log(`note notification after at most ${seconds(mail.at)} s`);
  await shot2("1-notification");
  expect(seen.buttons).toEqual(expect.arrayContaining(["Enter", "Copy code"]));
  await press("Copy code", "Case One");
  await expect.poll(() => help("clipboard", mail.code), { timeout: 15_000 }).toBe("the code");
});

test("2 an empty Notepad: asks first, the second press types", async () => {
  await home();
  spawn("notepad.exe", [], { detached: true, stdio: "ignore" }).unref();
  console.log(`note ${await help("front", "Notepad")}`);
  const mail = ring("Case Two");
  await expectToast("Case Two");
  const at = Date.now();
  await press("Enter", "Case Two");
  await expectToast("Enter the code in");
  console.log(`note asked after ${seconds(at)} s`);
  await shot2("2-asks");
  expect(await help("notepad", mail.code)).toBe("empty");
  await press("Enter", "Enter the code in");
  await expect.poll(() => help("notepad", mail.code), { timeout: 15_000 }).toBe("the code");
  await expectToast("Code entered");
});

for (const which of ["chrome", "edge"] as const) {
  for (const [kind, secret] of [
    ["one", false],
    ["boxes", false],
    ["one", true],
  ] as const) {
    test(`3 ${which}, ${kind === "one" ? "one field" : "a box per digit"}${secret ? ", private window" : ""}: asks, then types`, async () => {
      test.skip(!existsSync(BROWSERS[which][0]), `${which} is not on this machine`);
      await home();
      const page = await openPage(which, "http://localhost", kind, secret);
      const mail = ring("Case Three");
      await expectToast("Case Three");
      await press("Enter", "Case Three");
      await expectToast("Enter the code in");
      await expectNothing(page);
      const at = Date.now();
      await press("Enter", "Enter the code in");
      await expectTyped(page, mail.code);
      console.log(`note typed after ${seconds(at)} s`);
      await expectToast("Code entered");
    });
  }
}

for (const [address, expected] of [
  ["https://login.shop.test", "types"],
  ["http://login.shop.test", "asks"],
  ["https://www.shop.test", "asks"],
  ["https://login.other.test", "refuses"],
  ["https://login.shop.test.other.test", "refuses"],
  ["https://loginshop.test", "refuses"],
] as const) {
  test(`4 a listed sender, the page is ${address}: ${expected}`, async () => {
    const which: Name = existsSync(BROWSERS.chrome[0]) ? "chrome" : "edge";
    await home();
    const page = await openPage(which, address);
    const mail = ring("Case Four", LISTED);
    await expectToast("Case Four");
    const at = Date.now();
    await press("Enter", "Case Four");
    if (expected === "types") {
      await expectTyped(page, mail.code);
      console.log(`note typed after ${seconds(at)} s`);
      return;
    }
    await expectToast(
      expected === "asks"
        ? "Enter the code in"
        : `This page is ${new URL(address).host.replaceAll(".", "\\.")}, but the code is from shop\\.test`,
    );
    if (address === "https://login.other.test") await shot2("4-refuses");
    await expectNothing(page);
  });
}

test("5 an old code: no Enter on the notification", async () => {
  await home();
  ring("Case Five Old", LISTED, -1);
  expect((await expectToast("Case Five Old")).buttons).not.toContain("Enter");
});

for (const gone of ["where", "code"] as const) {
  test(`5 a code replaced before the press (${gone}): nothing typed`, async () => {
    await home();
    const page = await openPage(
      existsSync(BROWSERS.chrome[0]) ? "chrome" : "edge",
      "https://login.shop.test",
    );
    const mail = ring("Case Five", LISTED);
    await expectToast("Case Five");
    codes.set(mail.id, { code: null, sites: gone === "where" ? null : LISTED });
    await press("Enter", "Case Five");
    const next = await toast(
      gone === "where" ? "Klorn can't enter this code now" : "not entered|could|open the mail|gone",
      12,
    );
    expect(next).not.toBeNull();
    await expectNothing(page);
  });
}

test("6 two codes in a row: the newer one is typed, the older one is not", async () => {
  await home();
  const page = await openPage(
    existsSync(BROWSERS.chrome[0]) ? "chrome" : "edge",
    "https://login.shop.test",
  );
  const first = ring("Case Six Older", LISTED);
  await expectToast("Case Six Older");
  await help("away");
  const second = ring("Case Six Newer", LISTED);
  // What the server does once a newer code of the sender is there.
  codes.set(first.id, { code: null, sites: null });
  await wait(1500);
  if (await toast("Case Six Older", 2)) {
    await press("Enter", "Case Six Older");
    await expectNothing(page);
  }
  await expectToast("Case Six Newer");
  await press("Enter", "Case Six Newer");
  await expectTyped(page, second.code);
});

test("7 the mail was open in Klorn before; the sign-in page is in front", async () => {
  const app = await home();
  await go(app, "/email/e-1", "we can sign this week");
  const page = await openPage(
    existsSync(BROWSERS.chrome[0]) ? "chrome" : "edge",
    "https://login.shop.test",
  );
  const mail = ring("Case Seven", LISTED);
  await expectToast("Case Seven");
  await press("Enter", "Case Seven");
  await expectTyped(page, mail.code);
});

test("7 Klorn itself is in front: nothing is typed anywhere unasked", async () => {
  const app = await home();
  const page = await openPage(
    existsSync(BROWSERS.chrome[0]) ? "chrome" : "edge",
    "https://login.shop.test",
  );
  await go(app, "/email/e-1", "we can sign this week");
  // Klorn really is in front: only then does the case ask anything.
  const front = await help("front-app");
  console.log(`note Klorn: ${front}`);
  expect(front).toContain("front True");
  const mail = ring("Case Eight", LISTED);
  await expectToast("Case Eight");
  await press("Enter", "Case Eight");
  await expectToast("Click the field for the code");
  await expectNothing(page);
  expect(await app.evaluate((code) => document.body.innerText.includes(code), mail.code)).toBe(
    false,
  );
});
