import type { CDPSession, Page } from "@playwright/test";
import { HOTKEYS } from "../src/lib/hotkeys";
import {
  DESKTOP,
  expect,
  FLAGS_ON,
  type Handler,
  listMail,
  type MockApi,
  mailbox,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The mail keys (KEYBOARD_TRIAGE), every API call mocked. No key acts while
 * someone types, in any box and with a Korean input method; typing on before the
 * reply box is there is text too; what a key did to a mail, Z takes back; and no
 * key sends a mail.
 */

const FIRST = listMail("e-1", "Contract renewal");
const SECOND = listMail("e-2", "Delivery date");
const LETTERS = "hello 12345 euzrcxoj#![]?/ g m";
const KOREAN = "\uD655\uC778\uD588\uC2B5\uB2C8\uB2E4";
const SEND_CARD = {
  id: "act-1",
  toolName: "send_email",
  toolArgs: JSON.stringify({ to: "min@partner.example", subject: "Terms", body: "Attached." }),
  status: "PENDING",
  createdAt: new Date().toISOString(),
  reasoning: null,
  targetLabel: null,
  conversationTitle: null,
};

const context = (newerId: string | null, olderId: string | null) => ({
  tier: "INFO",
  tierReason: null,
  linkedInboxAccountId: null,
  firstContact: false,
  repliedCount: null,
  senderLabel: null,
  newerId,
  olderId,
});

interface Options {
  path?: string;
  on?: boolean;
  extra?: Handler;
}

async function open(page: Page, { path = "/email", on = true, extra }: Options = {}) {
  const full = (row: Record<string, unknown>) => ({
    ...row,
    threadId: null,
    cc: null,
    body: "Could you confirm?",
    renderHtml: null,
    unsubscribe: null,
    attachments: [],
    canReply: true,
  });
  const box = mailbox([FIRST, SECOND], (call) => {
    const own = extra?.(call);
    if (own) return own;
    const lane = { itemId: "item-1", undoToken: "undo-1" };
    if (call.path === "/api/inbox/firewall/email/e-1") return { body: { ok: true, ...lane } };
    if (call.path === "/api/inbox/firewall/item-1/undo") {
      return { body: { ok: true, tier: "INFO", alreadyUndone: false } };
    }
    if (call.path === "/api/email/g-e-1/archive/undo") {
      box.gone.delete("e-1");
      return { body: { ok: true, emailId: "e-1" } };
    }
    if (call.path === "/api/auth/me") {
      const user = { ...signedInUser(FLAGS_ON), mailV3: true, shellV3: true, keyboardTriage: on };
      return { body: { user } };
    }
    if (call.path === "/api/email/e-1" && call.method === "GET") return { body: full(FIRST) };
    if (call.path === "/api/email/e-2" && call.method === "GET") return { body: full(SECOND) };
    if (call.path === "/api/email/e-1/reader-context") return { body: context(null, "e-2") };
    if (call.path === "/api/email/e-2/reader-context") return { body: context("e-1", null) };
    return undefined;
  });
  const api = await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  await page.goto(path);
  return api;
}

/** What was asked of the server about mail; the app's own start-up posts are not. */
const changes = (api: MockApi) =>
  api.writes().filter((call) => !/^\/api\/(analytics|automations|auth)(\/|$)/.test(call.path));

const row = (page: Page, subject: string) =>
  page.getByRole("link", { name: new RegExp(subject) }).first();
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const replyText = (page: Page) => page.getByRole("textbox", { name: "Reply text" });

async function openList(page: Page, options: Options = {}) {
  const api = await open(page, options);
  // The list is read again once the lane counts pick the first lane, and is
  // empty in between: a key pressed then finds no mail.
  await expect(page.getByText(/^Push · 2 /)).toBeVisible();
  await expect(row(page, "Contract renewal")).toBeVisible();
  return api;
}

async function openReader(page: Page, options: Options = {}) {
  const api = await open(page, { path: "/email/e-1?markRead=false", ...options });
  await expect(heading(page, "Contract renewal")).toBeVisible();
  await expect(replyText(page)).toBeVisible();
  return api;
}

/** Korean the way an input method types it: the key is 229, the text is composed. */
async function typeKorean(cdp: CDPSession) {
  const steps = [
    ["KeyG", "\u314E"],
    ["KeyH", "\uD638"],
    ["KeyK", "\uD654"],
    ["KeyE", "\uD655"],
  ];
  for (const [code, text] of steps) {
    const press = { code, key: "Process", windowsVirtualKeyCode: 229 };
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...press });
    await cdp.send("Input.imeSetComposition", { text, selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...press });
  }
  await cdp.send("Input.insertText", { text: KOREAN });
}

test.use({ viewport: DESKTOP });
test.describe.configure({ timeout: 90_000 });

test("letters and Korean in every box of the open mail are text", async ({ page }) => {
  const api = await openReader(page);
  const cdp = await page.context().newCDPSession(page);
  const boxes = page.locator("main input[type=text], main input:not([type]), main textarea");
  const count = await boxes.count();
  expect(count).toBeGreaterThanOrEqual(3);
  for (let i = 0; i < count; i++) {
    const field = boxes.nth(i);
    if (!(await field.isVisible())) continue;
    await field.fill("");
    await field.focus();
    await page.keyboard.type(LETTERS);
    await expect(field).toHaveValue(LETTERS);
    await field.fill("");
    await typeKorean(cdp);
    await expect(field).toHaveValue(KOREAN);
  }
  await expect(heading(page, "Contract renewal")).toBeVisible();
  expect(changes(api)).toEqual([]);
});

test("letters and Korean in search and in a new mail are text", async ({ page }) => {
  const api = await openList(page);
  const cdp = await page.context().newCDPSession(page);
  await page.keyboard.press("j");
  await page.keyboard.press("/");
  const search = page.getByPlaceholder(/^Search mail/);
  await expect(search).toBeFocused();
  await page.keyboard.type(LETTERS);
  await expect(search).toHaveValue(LETTERS);
  await search.fill("");
  await typeKorean(cdp);
  await expect(search).toHaveValue(KOREAN);
  await search.fill("");
  await search.blur();

  await page.keyboard.press("c");
  const compose = page.getByRole("dialog");
  await expect(compose).toBeVisible();
  const fields = compose.locator(
    "input[type=text], input[type=email], input:not([type]), textarea",
  );
  expect(await fields.count()).toBeGreaterThanOrEqual(2);
  for (const field of await fields.all()) {
    if (!(await field.isVisible())) continue;
    await field.focus();
    await page.keyboard.type("hello euz1");
    await expect(field).toHaveValue("hello euz1");
    await field.fill("");
    await typeKorean(cdp);
    await expect(field).toHaveValue(KOREAN);
    await field.fill("");
  }
  await expect(row(page, "Contract renewal")).toBeVisible();
  expect(changes(api)).toEqual([]);
});

test("typing on right after R, before the box is there, changes no mail", async ({ page }) => {
  let release = () => {};
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const api = await openList(page);
  await page.route("**/api/email/e-1", async (route) => {
    await slow;
    await route.fallback();
  });
  await page.keyboard.press("j");
  await page.keyboard.press("r");
  await page.keyboard.type("hello, euz 123");
  await page.waitForURL(/\/email\/e-1/);
  await page.keyboard.type("hello, euz 123");
  release();
  await expect(replyText(page)).toBeFocused();
  await page.keyboard.type("Hi");
  await expect(replyText(page)).toHaveValue("Hi");
  expect(changes(api)).toEqual([]);
  // Out of the box again, the keys are keys.
  await replyText(page).blur();
  await page.keyboard.press("j");
  await expect(heading(page, "Delivery date")).toBeVisible();
});

test("typing on after R is text however long the mail takes to open", async ({ page }) => {
  test.slow();
  const api = await openList(page);
  await page.route(/focus=reply/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 11_000));
    await route.continue();
  });
  await page.keyboard.press("j");
  await page.keyboard.press("r");
  await page.waitForURL(/\/email\/e-1/);
  await page.keyboard.type("hello, euz 123");
  await expect(replyText(page)).toBeFocused();
  expect(changes(api)).toEqual([]);
});

test("after R, a mail that does not load gives the keys back", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/404/);
  await openList(page, {
    extra: (call) =>
      call.path === "/api/email/e-1" && call.method === "GET"
        ? { status: 404, body: { error: "Not found" } }
        : undefined,
  });
  await page.keyboard.press("j");
  await page.keyboard.press("r");
  await page.waitForURL(/\/email\/e-1/);
  await expect(async () => {
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog")).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 8_000 });
});

test("in the list, Z takes back Done, Delete and spam", async ({ page }) => {
  const api = await openList(page);
  for (const key of ["e", "#", "!"]) {
    await page.keyboard.press("Escape");
    await page.keyboard.press("j");
    await page.keyboard.press(key);
    await expect(row(page, "Contract renewal"), key).toHaveCount(0);
    if (key === "e") await shot(page, "keys-done-undo");
    await expect(page.getByRole("button", { name: /^Undo/ }).first(), key).toBeEnabled();
    const before = changes(api).length;
    await page.keyboard.press("z");
    await expect.poll(() => changes(api).length, key).toBeGreaterThan(before);
    expect(changes(api).at(-1)?.path, key).toMatch(/undo/);
    await expect(row(page, "Contract renewal"), key).toBeVisible();
  }
});

test("in the list, Z takes back a lane move and U is its own way back", async ({ page }) => {
  const api = await openList(page);
  await page.keyboard.press("j");
  await page.keyboard.press("1");
  await expect.poll(() => changes(api).length).toBe(1);
  await page.keyboard.press("z");
  await expect.poll(() => changes(api).at(-1)?.path).toMatch(/undo/);
  const sent = () =>
    api.writes("/api/email/bulk").map((call) => (call.body as { action: string }).action);
  await page.keyboard.press("u");
  await expect.poll(sent).toEqual(["mark-unread"]);
});

test("in the open mail, Z takes back Done and a lane move", async ({ page }) => {
  const api = await openReader(page);
  await page.keyboard.press("1");
  await expect.poll(() => changes(api).length).toBe(1);
  await page.keyboard.press("z");
  await expect.poll(() => changes(api).at(-1)?.path).toMatch(/undo/);
  // While the undo runs, E is refused ("Still working on the last action").
  await expect(page.getByText("Lane restored.").first()).toBeVisible();
  await page.keyboard.press("e");
  await expect(heading(page, "Delivery date")).toBeVisible();
  const before = changes(api).length;
  await page.keyboard.press("z");
  await expect.poll(() => changes(api).length).toBeGreaterThan(before);
  expect(changes(api).at(-1)?.path).toMatch(/undo/);
});

test("no key sends a reply that is written and ready", async ({ page, consoleGuard }) => {
  // Some keys go to other pages, whose data is not mocked here.
  consoleGuard.allow(/TypeError/);
  const sends = /\/(send|compose|approve|forward)$/;
  for (const keys of new Set(HOTKEYS.flatMap((def) => def.keys))) {
    const api = await openReader(page);
    await replyText(page).fill("Ready to go");
    await replyText(page).blur();
    for (const chord of keys.split(" ")) {
      await page.keyboard.press(chord.replace("mod", "Control").replace("shift", "Shift"));
    }
    await page.waitForTimeout(150);
    expect(
      changes(api).filter((call) => sends.test(call.path)),
      keys,
    ).toEqual([]);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
});

test("A does not approve a mail that goes out; it says to press the button", async ({ page }) => {
  const api = await open(page, {
    path: "/assistant/approvals",
    extra: (call) =>
      call.path === "/api/chat/pending-actions" ? { body: { actions: [SEND_CARD] } } : undefined,
  });
  await expect(page.getByText("min@partner.example")).toBeVisible();
  await page.keyboard.press("j");
  await page.keyboard.press("a");
  await expect(
    page.getByText("This sends an email. Press its button to approve it."),
  ).toBeVisible();
  await shot(page, "keys-approve-refused");
  expect(changes(api)).toEqual([]);
});

test("switched off for this person, the keys do nothing", async ({ page }) => {
  const api = await openList(page, { on: false });
  await page.keyboard.type("jeuh1#rc");
  await expect(row(page, "Contract renewal")).toBeVisible();
  await expect(page).toHaveURL(/\/email$/);
  expect(changes(api)).toEqual([]);
});
