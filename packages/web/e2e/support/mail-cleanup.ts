import { test as base, expect, type Locator, type Page, type Request } from "@playwright/test";

/**
 * Shared set-up for the mail clean-up specs (docs/design/mail-cleanup-actions.md,
 * PR3-PR6): a signed-in user whose /me flags the spec picks, every /api call
 * answered here (no API server is reached; an unknown clean-up endpoint fails
 * the test rather than getting an empty answer), the API WebSocket held open
 * locally, and a guard that fails the test on any console error or uncaught
 * page error unless the test expected it. Only /api and the WebSocket are
 * intercepted: other hosts are kept out by the browser's host-resolver rules
 * where the run sets them (CI does).
 */

export type Lang = "en" | "ko" | "zh";
export type Theme = "light" | "dark";

/** The /me flags that open the clean-up surfaces (`user.*`). */
export interface Flags {
  mailCleanup: boolean;
  mailSpamActions: boolean;
  senderBlock: boolean;
  unsubscribeActions: boolean;
  chatMailActions: boolean;
}

export const FLAGS_ON: Flags = {
  mailCleanup: true,
  mailSpamActions: true,
  senderBlock: true,
  unsubscribeActions: true,
  chatMailActions: true,
};

export const FLAGS_OFF: Flags = {
  mailCleanup: false,
  mailSpamActions: false,
  senderBlock: false,
  unsubscribeActions: false,
  chatMailActions: false,
};

export const PHONE = { width: 390, height: 844 };
export const DESKTOP = { width: 1440, height: 900 };
export const MINUTE = 60_000;
export const HASH = "a".repeat(64);

export function signedInUser(flags: Flags): Record<string, unknown> {
  return {
    id: "user-1",
    email: "first-user@example.com",
    name: "First User",
    plan: "PRO",
    role: "USER",
    googleConnected: true,
    hasAnyMailSource: true,
    unifiedHome: true,
    mailV2: true,
    // Only the flags that are on, the way /me sends them.
    ...Object.fromEntries(Object.entries(flags).filter(([, on]) => on)),
  };
}

/** A row of GET /api/email. */
export function listMail(
  id: string,
  subject: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    gmailId: `g-${id}`,
    threadId: `t-${id}`,
    linkedInboxAccountId: null,
    from: "Weekly Digest <news@shop.example>",
    senderEmail: "news@shop.example",
    trust: null,
    tier: "INFO",
    tierReason: null,
    to: "first-user@example.com",
    subject,
    snippet: null,
    date: new Date(Date.now() - 40 * MINUTE).toISOString(),
    labels: ["INBOX"],
    isRead: true,
    isStarred: false,
    priority: "NORMAL",
    category: null,
    summary: null,
    keyPoints: [],
    actionItems: [],
    sentiment: null,
    needsReply: false,
    attachmentCount: 0,
    attachmentCandidateCount: 0,
    attachmentPendingCount: 0,
    attachmentFallbackCount: 0,
    attachmentUnsupportedCount: 0,
    attachmentCategories: [],
    candidateProfilePreview: null,
    candidateIntake: null,
    ...over,
  };
}

export interface ApiCall {
  method: string;
  path: string;
  search: string;
  body: unknown;
}

export interface Reply {
  status?: number;
  body: unknown;
}

/** Answers a call, or undefined to fall through to the shared answers. */
export type Handler = (call: ApiCall) => Reply | undefined;

const LANE = { total: 2, unread: 0, threads: 2 };

const SHARED: Record<string, unknown> = {
  "/api/email/lane-counts": {
    counts: { PUSH: LANE, MEETING: LANE, QUEUE: LANE, INFO: LANE, SILENT: LANE },
  },
  "/api/email/inboxes": { inboxes: [] },
  "/api/notifications": { notifications: [] },
  "/api/notifications/alert-endpoints": { endpoints: [] },
  "/api/chat/conversations": { conversations: [] },
  "/api/chat/pending-actions": { actions: [] },
};

/** POST /api/email/actions actions that take mail out of the list. */
const LEAVING = new Set(["trash", "archive", "spam"]);

/**
 * A mocked mailbox: GET /api/email lists `rows` minus what an action moved,
 * POST /api/email/actions answers one batch per call (`b-1`, `b-2`, …) and its
 * undo brings that batch's mail back.
 */
export function mailbox(rows: ReadonlyArray<Record<string, unknown>>, extra?: Handler) {
  const gone = new Set<string>();
  const batches = new Map<string, string[]>();
  const handler: Handler = (call) => {
    const answered = extra?.(call);
    if (answered) return answered;
    if (call.path === "/api/email" && call.method === "GET") {
      const emails = rows.filter((row) => !gone.has(String(row.id)));
      return { body: { emails, source: "gmail", total: emails.length, unread: 0, page: 1 } };
    }
    if (call.path === "/api/email/actions" && call.method === "POST") {
      const { action, ids } = call.body as { action: string; ids: string[] };
      const batchId = `b-${batches.size + 1}`;
      batches.set(batchId, ids);
      if (LEAVING.has(action)) for (const id of ids) gone.add(id);
      const data = {
        batchId,
        status: "DONE",
        requested: ids.length,
        succeeded: ids.length,
        failed: [],
      };
      return { body: { success: true, data } };
    }
    const undo = call.path.match(/^\/api\/email\/actions\/([^/]+)\/undo$/);
    if (undo && call.method === "POST") {
      const ids = batches.get(undo[1] ?? "") ?? [];
      for (const id of ids) gone.delete(id);
      const data = { batchId: undo[1], restored: ids.length, failed: [], late: 0 };
      return { body: { success: true, data } };
    }
    if (call.path === "/api/email/bulk" && call.method === "POST") {
      const { ids = [], action } = call.body as { ids?: string[]; action?: string };
      if (action === "archive") for (const id of ids) gone.add(id);
      return { body: { updated: ids.length, failed: [] } };
    }
    if (/^\/api\/email\/[^/]+\/later$/.test(call.path)) return { body: { ok: true } };
    return undefined;
  };
  return { handler, gone, batches };
}

export interface MockApi {
  calls: ApiCall[];
  /** Paths no handler knew (answered `{}`). */
  unmocked: string[];
  /** The POST / DELETE calls to `path` (all of them when omitted). */
  writes(path?: string): ApiCall[];
}

function bodyOf(request: Request): unknown {
  const raw = request.postData();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export interface SignInOptions {
  flags: Flags;
  lang?: Lang;
  theme?: Theme;
  /** The Mail v2 view to start on (`klorn.mailV2.view`). */
  lane?: string;
  handler?: Handler;
}

/** The mocks signIn installed on each page, for the fixture's check. */
const MOCKS = new WeakMap<Page, MockApi>();

/** The clean-up endpoints: each one a test reaches must be mocked by it. */
const CLEANUP_ENDPOINT = /^[A-Z]+ \/api\/(email\/(actions|senders)|chat\/mail-plans)(\/|$)/;

/** Signs in (token, language, theme) and answers every /api call. */
export async function signIn(page: Page, options: SignInOptions): Promise<MockApi> {
  const { flags, lang = "en", theme = "light", lane = "INFO", handler } = options;
  await page.addInitScript(
    ({ lang, theme, lane }) => {
      localStorage.setItem("klorn-token", "test-token");
      localStorage.setItem("klorn-profile", JSON.stringify({ language: lang }));
      localStorage.setItem("klorn-theme", theme);
      sessionStorage.setItem(
        "klorn.mailV2.view",
        JSON.stringify({ lane, account: "all", filter: "none" }),
      );
    },
    { lang, theme, lane },
  );
  const api: MockApi = {
    calls: [],
    unmocked: [],
    writes: (path) =>
      api.calls.filter(
        (call) => call.method !== "GET" && (path === undefined || call.path === path),
      ),
  };
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const call: ApiCall = {
      method: request.method(),
      path: url.pathname,
      search: url.search,
      body: bodyOf(request),
    };
    api.calls.push(call);
    let reply = handler?.(call);
    if (!reply && call.path === "/api/auth/me") reply = { body: { user: signedInUser(flags) } };
    if (!reply && call.path in SHARED) reply = { body: SHARED[call.path] };
    if (!reply) {
      api.unmocked.push(`${call.method} ${call.path}`);
      reply = { body: {} };
    }
    return route.fulfill({
      status: reply.status ?? 200,
      contentType: "application/json",
      body: JSON.stringify(reply.body),
    });
  });
  MOCKS.set(page, api);
  return api;
}

/** Console errors and uncaught page errors seen during a test. */
export class ConsoleGuard {
  readonly seen: string[] = [];
  private readonly allowed: RegExp[] = [];

  constructor(page: Page) {
    page.on("console", (message) => {
      if (message.type() === "error") this.seen.push(message.text());
    });
    page.on("pageerror", (error) => this.seen.push(`pageerror: ${error.message}`));
  }

  /** A refusal the test provokes on purpose (its own console signal). */
  allow(pattern: RegExp): void {
    this.allowed.push(pattern);
  }

  unexpected(): string[] {
    return this.seen.filter((text) => !this.allowed.some((pattern) => pattern.test(text)));
  }
}

export const test = base.extend<{ consoleGuard: ConsoleGuard }>({
  consoleGuard: [
    async ({ page }, use) => {
      // The API WebSocket: held open here, so no connection is ever attempted.
      await page.routeWebSocket(/\/ws(\?|$)/, () => {});
      const guard = new ConsoleGuard(page);
      await use(guard);
      expect(guard.unexpected(), "console errors").toEqual([]);
      const unmocked = MOCKS.get(page)?.unmocked ?? [];
      const cleanup = unmocked.filter((call) => CLEANUP_ENDPOINT.test(call));
      expect(cleanup, "clean-up calls no mock answered").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** How far the page scrolls sideways (0 = no horizontal overflow). */
export function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return root.scrollWidth - window.innerWidth;
  });
}

/** Every visible button / link / menu item inside `root` at least `min` px tall. */
export async function expectTargets(root: Locator, min = 44): Promise<void> {
  const short = await root.evaluate((element, min) => {
    const targets = element.querySelectorAll<HTMLElement>(
      'button, a[href], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="switch"], label:has(input)',
    );
    return [...targets]
      .filter((target) => target.getClientRects().length > 0)
      .map((target) => ({
        name: (target.getAttribute("aria-label") ?? target.textContent ?? "").trim().slice(0, 40),
        height: target.getBoundingClientRect().height,
      }))
      .filter((target) => target.height < min - 0.5);
  }, min);
  expect(short, `targets under ${min}px`).toEqual([]);
}

/** The focused element shows a focus indicator (an outline or a ring). */
export function focusVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return false;
    const style = getComputedStyle(el);
    const outline = style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0;
    const ring = style.boxShadow !== "none" && style.boxShadow !== "";
    return el.matches(":focus-visible") && (outline || ring);
  });
}

/** Tab `times` through a dialog: focus never leaves it. */
export async function expectFocusTrapped(page: Page, dialog: Locator, times = 12): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await page.keyboard.press("Tab");
    const inside = await dialog.evaluate((root) => root.contains(document.activeElement));
    expect(inside, `focus inside the dialog after ${i + 1} Tab`).toBe(true);
  }
}

/**
 * The lowest text contrast inside `root`, as painted: every ancestor
 * background is composited (tints are translucent) and any CSS colour, oklch
 * included, is read back as sRGB pixels. Disabled controls are exempt
 * (WCAG 1.4.3). The same measure as reply-approvals.spec.ts.
 */
export function lowestContrast(root: Locator): Promise<{ ratio: number; text: string }> {
  return root.evaluate((root) => {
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
    // The root too: a label passed on its own is its own text.
    const all: Element[] = [root, ...root.querySelectorAll("*")];
    for (const el of all) {
      const text = [...el.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent?.trim())
        .join("");
      if (!text || el.closest(":disabled, [aria-disabled='true']") || el.tagName === "OPTION") {
        continue;
      }
      if (el.getClientRects().length === 0) continue;
      const layers: string[] = [];
      for (let at: Element | null = el; at; at = at.parentElement) {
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

/**
 * A switch's non-text contrast (WCAG 1.4.11, 3:1): its track against the
 * surface behind it, and its thumb against the track (the thumb's side is the
 * state).
 */
export function switchContrast(target: Locator): Promise<{ track: number; thumb: number }> {
  return target.evaluate((button) => {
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
    const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const behind: string[] = [];
    for (let at = button.parentElement; at; at = at.parentElement) {
      behind.unshift(getComputedStyle(at).backgroundColor);
    }
    const thumb = button.querySelector("span");
    if (!thumb) throw new Error("no thumb");
    const surface = luminance(["#fff", ...behind]);
    const trackLayers = ["#fff", ...behind, getComputedStyle(button).backgroundColor];
    const track = luminance(trackLayers);
    const knob = luminance([...trackLayers, getComputedStyle(thumb).backgroundColor]);
    return { track: ratio(surface, track), thumb: ratio(track, knob) };
  });
}

/** Text that looks like an untranslated i18n key (`mailClean.entry.trash`). */
export async function rawKeys(root: Locator): Promise<string[]> {
  const text = await root.innerText();
  return (
    text.match(
      /\b(mailClean|senderBlock|senderUnsubscribe|chatMail|mailV2|emailDetail|common|keys)\.[A-Za-z.]+\b/g,
    ) ?? []
  );
}

/** Asserts the theme the page actually loaded with. */
export async function expectTheme(page: Page, theme: Theme): Promise<void> {
  if (theme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
}

/** Screenshots for the pre-flip review live outside the repo. */
export const SHOTS_DIR = process.env.MAIL_CLEANUP_SHOTS_DIR ?? null;

/** Waits for running CSS transitions and animations (a sheet sliding in) to end. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        // A looping indicator (a spinner) never finishes.
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
}

export async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  await settle(page);
  await page.screenshot({ path: `${SHOTS_DIR}/${name}.png` });
}

/** Nothing lies over it: along its height, what is on top is the element itself. */
export const uncovered = (locator: Locator): Promise<boolean> =>
  locator.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return [0.1, 0.5, 0.9].every((part) => {
      const seen = document.elementFromPoint(left + Math.min(width / 2, 60), top + height * part);
      return seen !== null && (el.contains(seen) || seen === el);
    });
  });
