import type { Page } from "@playwright/test";
import {
  DESKTOP,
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
 * A mail, a reply or a forward that was closed before it was sent is kept in
 * memory only: loading the page again loses it although no field shows it. Both
 * buttons that load the page again say so first (src/lib/unsent-words.ts).
 */

test.use({ serviceWorkers: "block", viewport: DESKTOP });

const WORDS = /a closed mail that is not sent. It will be lost/;
const NEXT_BUILD = "feedfacefeedface";

const samePage = (page: Page) =>
  page.evaluate(() => (window as { __same?: boolean }).__same === true).catch(() => true);

async function open(page: Page, path: string, newer: boolean) {
  const user = { ...signedInUser(FLAGS_ON), mailV3: true, keyboardTriage: true, webForward: true };
  const box = mailbox([listMail("e-1", "Contract")], (call) => {
    if (call.path === "/api/auth/me") return { body: { user } };
    if (call.path === "/api/email/e-1" && call.method === "GET") {
      return {
        body: {
          ...listMail("e-1", "Contract"),
          threadId: null,
          cc: null,
          body: "Text",
          renderHtml: null,
          unsubscribe: null,
          attachments: [],
          canForward: true,
          canReply: true,
        },
      };
    }
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    if (call.path === "/api/email/e-1/reader-context") {
      return {
        body: {
          tier: "INFO",
          tierReason: null,
          linkedInboxAccountId: null,
          firstContact: false,
          repliedCount: null,
          senderLabel: null,
          newerId: null,
          olderId: null,
        },
      };
    }
    if (call.path === "/api/email/e-1/forward") {
      return {
        body: { subject: "Fwd: Contract", text: "Text", complete: true, textHash: "a".repeat(64) },
      };
    }
    return undefined;
  });
  if (newer) {
    await page.route("**/build-mark.json*", (route) =>
      route.fulfill({ json: { build: NEXT_BUILD } }),
    );
  }
  await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  await page.goto(path);
  await page.evaluate(() => {
    (window as { __same?: boolean }).__same = true;
  });
}

const reader = async (page: Page) => {
  await expect(page.getByRole("heading", { level: 1, name: "Contract" })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Mail actions" })).toBeVisible();
};

const KEPT = [
  {
    name: "a new mail that was closed",
    path: "/email",
    write: async (page: Page) => {
      await page.getByRole("button", { name: "Compose", exact: true }).click();
      const card = page.getByRole("dialog", { name: "New message" });
      await card.getByRole("textbox", { name: "Message", exact: true }).fill("Half written");
      await page.keyboard.press("Escape");
      await expect(card).toBeHidden();
    },
  },
  {
    name: "a reply left for the list",
    path: "/email/e-1?markRead=false",
    write: async (page: Page) => {
      await reader(page);
      await page
        .getByRole("toolbar", { name: "Mail actions" })
        .getByRole("button", { name: /^Reply/ })
        .click();
      const text = page.getByRole("textbox", { name: "Reply text" });
      await text.fill("Half a reply");
      await page.getByRole("link", { name: /^Mail/ }).first().click();
      await expect(text).toHaveCount(0);
    },
  },
  {
    name: "a forward that was closed",
    path: "/email/e-1?markRead=false",
    write: async (page: Page) => {
      await reader(page);
      await page.getByRole("button", { name: "Forward" }).click();
      const sheet = page.getByRole("dialog", { name: "Forward" });
      await sheet.getByLabel("Your note (optional)", { exact: true }).fill("Please look at this");
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
    },
  },
];

for (const { name, path, write } of KEPT) {
  test(`Update names ${name}; the second press loads`, async ({ page }) => {
    await open(page, path, true);
    await write(page);
    const update = page.getByRole("button", { name: "Update", exact: true });
    await update.click();
    await expect(page.getByText(WORDS)).toBeVisible();
    await page.waitForTimeout(500);
    expect(await samePage(page)).toBe(true);
    if (path === "/email") await shot(page, "update-kept-mail");
    await update.click();
    await expect.poll(() => samePage(page)).toBe(false);
  });

  test(`the line for a missing file names ${name} too`, async ({ page, consoleGuard }) => {
    // The file that is gone, and nothing else.
    consoleGuard.allow(/status of 404|0000-gone\.js/);
    await open(page, path, false);
    await write(page);
    await page.evaluate(() => {
      const script = document.createElement("script");
      script.src = "/_next/static/chunks/0000-gone.js";
      document.head.append(script);
    });
    const line = page.locator("#klorn-missing-files");
    await expect(line).toBeVisible({ timeout: 15_000 });
    expect(await samePage(page)).toBe(true);
    await line.getByRole("button").click();
    await expect(line.getByText(WORDS)).toBeVisible();
    await page.waitForTimeout(500);
    expect(await samePage(page)).toBe(true);
    await line.getByRole("button").click();
    await expect.poll(() => samePage(page)).toBe(false);
  });
}

test("nothing kept: one press loads", async ({ page }) => {
  await open(page, "/email", true);
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  const card = page.getByRole("dialog", { name: "New message" });
  const text = card.getByRole("textbox", { name: "Message", exact: true });
  await text.fill("Half written");
  await text.fill("");
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect.poll(() => samePage(page)).toBe(false);
});

test.describe("beside the card that offers notifications", () => {
  /** What the card needs to come: nobody has said yes or no yet. */
  const offered = async (page: Page) => {
    await page.addInitScript(() => {
      Object.defineProperty(Notification, "permission", { get: () => "default" });
      // The browser's own question, not answered.
      Notification.requestPermission = () => new Promise(() => {});
    });
    await page.clock.install();
    await open(page, "/email", true);
    const offer = page.getByRole("dialog", { name: "Enable push notifications" });
    await expect(offer).toBeVisible();
    await expect(page.locator("[data-update-card]")).toBeVisible();
    // A page left while it still loads reports the cut requests as errors.
    await page.waitForLoadState("networkidle");
    return offer;
  };

  test("a quiet window still moves to the new version by itself", async ({
    page,
    consoleGuard,
    browserName,
  }) => {
    // The reload cuts the list that is being fetched, and these two say so. Firefox
    // prints no text of an Error; what it is about is pinned by WebKit's line here.
    if (browserName === "webkit")
      consoleGuard.allow(/^\[client error\] TypeError: Load failed \{scope: email\.v2\.load,/);
    if (browserName === "firefox") consoleGuard.allow(/^\[client error\] \S+ JSHandle@object$/);
    await offered(page);
    await page.clock.runFor(60_000);
    expect(await samePage(page)).toBe(true);
    await page.clock.runFor(120_000);
    await expect.poll(() => samePage(page)).toBe(false);
    // The person is where they were.
    await expect(page.getByText("Contract").first()).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/email");
  });

  test("not with a new mail open", async ({ page }) => {
    await offered(page);
    await page.getByRole("button", { name: "Compose", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "New message" })).toBeVisible();
    await page.clock.runFor(10 * 60_000);
    await page.waitForTimeout(500);
    expect(await samePage(page)).toBe(true);
  });

  test("not while the card itself is at work", async ({ page }) => {
    const offer = await offered(page);
    // The update card lies over it: a click by script, as a key press would do.
    await offer.getByRole("button", { name: "Enable", exact: true }).evaluate((el) => {
      (el as HTMLButtonElement).click();
    });
    await expect(offer.getByRole("button", { name: "Enabling" })).toBeDisabled();
    await page.clock.runFor(10 * 60_000);
    await page.waitForTimeout(500);
    expect(await samePage(page)).toBe(true);
  });
});

test.describe("the update card on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("stands clear of the buttons of a new mail and of a reply", async ({ page }) => {
    await open(page, "/email", true);
    const update = page.locator("[data-update-card]");
    await expect(update).toBeVisible();
    await page.getByRole("button", { name: "Compose", exact: true }).tap();
    const compose = page.getByRole("dialog", { name: "New message" });
    await compose.getByRole("textbox", { name: "Message", exact: true }).fill("Half written");
    for (const name of ["Close", "Cancel"]) {
      await compose.getByRole("button", { name, exact: true }).tap({ trial: true });
    }
    await expect(compose.getByRole("button", { name: "Send", exact: true })).toBeInViewport();
    await shot(page, "update-card-phone-mail");
    await compose.getByRole("button", { name: "Close", exact: true }).tap();

    await page.getByText("Contract").first().tap();
    await reader(page);
    await page
      .getByRole("toolbar", { name: "Mail actions" })
      .getByRole("button", { name: /^Reply/ })
      .tap();
    await page.getByRole("textbox", { name: "Reply text" }).fill("Half a reply");
    await shot(page, "update-card-phone-sheet");
    await page.getByRole("button", { name: "Send this reply" }).tap({ trial: true });
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /^(close|dismiss|hide)/i })
      .first()
      .tap({ trial: true });
  });
});
