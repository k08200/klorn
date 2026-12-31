import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  listMail,
  mailbox,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * What stands at the bottom until somebody answers (notice-stack.tsx): the
 * offer of notifications, a newer version, the line about a missing file. They
 * stand one above the other, and the page ends above them.
 */

test.use({ serviceWorkers: "block" });

const ALERTS = "[data-standing]";
const UPDATE = "[data-update-card]";
const MISSING = "#klorn-missing-files";

async function open(page: Page, path: string, { alerts = false, update = false } = {}) {
  if (alerts) {
    await page.addInitScript(() => {
      Object.defineProperty(Notification, "permission", { get: () => "default" });
    });
  }
  if (update) {
    await page.route("**/build-mark.json*", (route) =>
      route.fulfill({ json: { build: "feedfacefeedface" } }),
    );
  }
  const mail = {
    ...listMail("e-1", "Contract"),
    threadId: null,
    cc: null,
    body: "Text\n".repeat(30),
    renderHtml: null,
    unsubscribe: null,
    attachments: [
      {
        id: "a-1",
        filename: "contract.pdf",
        mimeType: "application/pdf",
        size: 482_000,
        summary: null,
        textPreview: null,
        keyPoints: [],
        extractedFields: {},
        category: null,
        analysisStatus: "DONE",
        analysisError: null,
      },
    ],
    canForward: true,
    canReply: true,
  };
  const context = {
    tier: "PUSH",
    tierReason: null,
    linkedInboxAccountId: null,
    firstContact: false,
    repliedCount: null,
    senderLabel: null,
    newerId: null,
    olderId: null,
  };
  const waits = {
    id: "pushMail:e-1",
    kind: "pushMail",
    sourceId: "e-1",
    title: "Contract",
    why: "Asked you a question",
    from: "Dana Park <dana@example.com>",
    tier: "PUSH",
    inboxAccountId: null,
    inboxLabel: null,
    primaryAction: "reply",
    href: "/email/e-1",
    at: new Date(Date.now() - 60_000).toISOString(),
    overdue: false,
  };
  const me = { ...signedInUser(FLAGS_ON), mailV3: true, shellV3: true, peopleHome: true };
  const box = mailbox([listMail("e-1", "Contract")], (call) => {
    if (call.path === "/api/auth/me") return { body: { user: me } };
    if (call.path === "/api/today/needs-you") {
      return { body: { items: [waits], needsYouCount: 1, incomplete: [], generatedAt: "" } };
    }
    if (call.path === "/api/email/e-1") return { body: mail };
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    if (call.path === "/api/email/e-1/reader-context") return { body: context };
    if (call.path === "/api/email/e-1/caution") return { body: { emailId: "e-1", caution: null } };
    if (call.path === "/api/email/e-1/answer-choices") {
      return {
        body: {
          emailId: "e-1",
          to: "dana@example.com",
          subject: "Re: Contract",
          question: "Move payment to 45 days?",
          change: null,
          highlights: [],
          choices: [
            { label: "Yes", reply: "Yes, that works." },
            { label: "No", reply: "I would rather keep 30 days." },
          ],
          cached: false,
        },
      };
    }
    if (call.path === "/api/calendar") return { body: { events: [] } };
    return undefined;
  });
  await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  await page.goto(path);
  await expect(page.locator("#main")).toBeVisible();
}

const standing = `${ALERTS}, ${UPDATE}, ${MISSING}`;

/** Controls of the page that a notice lies on, and notices that lie on each other. */
const covered = (page: Page) =>
  page.evaluate((notices) => {
    const out: string[] = [];
    const name = (el: Element) =>
      (el.textContent || el.getAttribute("aria-label") || el.tagName).trim();
    /** The part of it that is drawn: what a scrolled pane cuts off is not there. */
    const drawn = (el: Element) => {
      let { left, top, right, bottom } = el.getBoundingClientRect();
      for (let up = el.parentElement; up; up = up.parentElement) {
        if (getComputedStyle(up).overflowY === "visible") continue;
        const pane = up.getBoundingClientRect();
        left = Math.max(left, pane.left);
        right = Math.min(right, pane.right);
        top = Math.max(top, pane.top);
        bottom = Math.min(bottom, pane.bottom);
      }
      return { left, top, right, bottom };
    };
    for (const el of document.querySelectorAll("button, a[href], input, textarea")) {
      const { left, top, right, bottom } = drawn(el);
      if (right - left < 4 || bottom - top < 4) continue;
      const x = (left + right) / 2;
      for (const y of [top + 2, (top + bottom) / 2, bottom - 2]) {
        const over = document.elementFromPoint(x, y)?.closest(notices);
        if (over && !over.contains(el)) out.push(`${name(el)} under ${name(over)}`);
      }
    }
    return [...new Set(out)];
  }, standing);

async function missFile(page: Page) {
  await page.route("**/_next/static/chunks/0000-gone.js", (route) =>
    route.fulfill({ status: 404, contentType: "text/html", body: "" }),
  );
  await page.evaluate(() => {
    const file = document.createElement("script");
    file.src = "/_next/static/chunks/0000-gone.js";
    document.head.append(file);
  });
  await expect(page.locator(MISSING)).toBeVisible({ timeout: 40_000 });
}

const SIZES = [
  [390, 844],
  [640, 800],
  [1024, 740],
  [1202, 832],
  [1440, 900],
] as const;

for (const [width, height] of SIZES) {
  test.describe(`${width}×${height}`, () => {
    test.use({ viewport: { width, height } });
    // The card about notifications floats from 600px on.
    const alerts = width >= 600;

    for (const path of ["/email", "/calendar", "/email/e-1?markRead=false"]) {
      test(`both cards stand free, and nothing of ${path} is under them`, async ({ page }) => {
        await open(page, path, { alerts, update: true });
        await expect(page.locator(UPDATE)).toBeVisible();
        if (alerts) await expect(page.locator(ALERTS)).toBeVisible();
        await shot(page, `notices-${path.split(/[/?]/).slice(1, 3).join("-")}-${width}`);
        await expect.poll(() => covered(page)).toEqual([]);
        await page.locator(UPDATE).getByRole("button", { name: "Later" }).click();
        if (alerts) await page.locator(ALERTS).getByRole("button", { name: "Later" }).click();
        await expect(page.locator(standing)).toHaveCount(0);
        await expect(page.locator("html")).not.toHaveAttribute("data-notices");
      });
    }

    test("Home keeps its answers free of the newer version", async ({ page }) => {
      await open(page, "/today", { update: true });
      await expect(page.locator(UPDATE)).toBeVisible();
      await expect(page.getByRole("button", { name: "Write my own" })).toBeVisible();
      await shot(page, `notices-home-${width}`);
      await expect.poll(() => covered(page)).toEqual([]);
      await page.getByRole("button", { name: "Write my own" }).click({ timeout: 5_000 });
      await page.getByLabel("Your message").fill("Friday works.");
      await shot(page, `notices-home-reply-${width}`);
      // On a phone it goes to the top meanwhile, over the bar there.
      if (width >= 600) await expect.poll(() => covered(page)).toEqual([]);
      await page.getByRole("button", { name: "Send reply" }).click({ trial: true });
    });
  });
}

test.describe("1202×832", () => {
  test.use({ viewport: { width: 1202, height: 832 } });

  test("a reply keeps its suggestions free of the offer", async ({ page }) => {
    await open(page, "/email/e-1?markRead=false", { alerts: true });
    await expect(page.locator(ALERTS)).toBeVisible();
    const text = page.getByRole("textbox", { name: "Reply text" });
    if (!(await text.isVisible())) {
      await page
        .getByRole("toolbar", { name: "Mail actions" })
        .getByRole("button", { name: /^Reply/ })
        .click();
    }
    await text.fill("Friday works.");
    await shot(page, "notices-reply-1202");
    await expect.poll(() => covered(page)).toEqual([]);
  });

  test("a new mail's window leaves the notices free beside it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "/email", { alerts: true, update: true });
    await expect(page.locator(ALERTS)).toBeVisible();
    await page.getByRole("button", { name: "Compose", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "New message" })).toBeVisible();
    await shot(page, "notices-new-mail-1440");
    for (const card of [UPDATE, ALERTS]) {
      await page.locator(card).getByRole("button", { name: "Later" }).click({ timeout: 5_000 });
    }
  });

  test("the line about a missing file joins the others", async ({ page, consoleGuard }) => {
    consoleGuard.allow(/status of 404/);
    await open(page, "/email", { alerts: true });
    await missFile(page);
    await expect(page.locator(ALERTS)).toBeVisible();
    await shot(page, "notices-missing-1202");
    await expect.poll(() => covered(page)).toEqual([]);
  });
});

test.describe("a low window", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  test("shows the most urgent one only; the next follows", async ({ page }) => {
    await open(page, "/email", { alerts: true, update: true });
    await expect(page.locator(UPDATE)).toBeVisible();
    await expect(page.locator(ALERTS)).toBeHidden();
    await shot(page, "notices-low");
    await page.locator(UPDATE).getByRole("button", { name: "Later" }).click();
    await expect(page.locator(ALERTS)).toBeVisible();
    await expect.poll(() => covered(page)).toEqual([]);
  });
});
