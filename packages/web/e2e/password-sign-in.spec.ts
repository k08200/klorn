import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  listMail,
  mailbox,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * A password sign-in and a new account open in the look the account has. The
 * answers of those two routes do not name it, only /me does.
 */

const SHORT = {
  id: "user-1",
  email: "first-user@example.com",
  name: "First User",
  plan: "FREE",
  role: "USER",
  entitled: true,
  canSendOwnMail: true,
  paywalled: false,
  webCheckoutAvailable: true,
  unifiedHome: true,
  onboardingV2: true,
};
const WHOLE = {
  ...signedInUser(FLAGS_ON),
  ...SHORT,
  mailV3: true,
  shellV3: true,
  peopleHome: true,
};
type Me = "answers" | "slow" | "fails" | "refuses";

/** /me of the new session: the first answer as asked, every later one whole. */
async function visitor(page: Page, first: Me) {
  const box = mailbox([listMail("m-1", "Hello there")], (call) => {
    if (call.path === "/api/auth/login" || call.path === "/api/auth/register") {
      return { body: { token: "new-token", user: SHORT } };
    }
    if (call.path === "/api/health") return { body: { status: "ok", db: "connected" } };
    return undefined;
  });
  await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  // Signed out, but only before the first page. From then on every look the
  // window shows is noted: the old one has a sidebar and a phone header.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("visited")) {
      sessionStorage.setItem("visited", "1");
      localStorage.removeItem("klorn-token");
    }
    new MutationObserver(() => {
      const old = '[data-testid="sidebar"], [data-testid="phone-header"]';
      if ([...document.querySelectorAll(old)].some((el) => !el.closest(".ph-frame")))
        sessionStorage.setItem("old-look", "seen");
    }).observe(document, { childList: true, subtree: true });
  });
  let asked = 0;
  await page.route("**/api/auth/me", async (route) => {
    asked += 1;
    if (asked === 1 && first === "fails") {
      return route.fulfill({ status: 503, json: { error: "later" } });
    }
    if (asked === 1 && first === "refuses") {
      return route.fulfill({ status: 401, json: { error: "Session expired" } });
    }
    if (asked === 1 && first === "slow") await new Promise((done) => setTimeout(done, 5_000));
    return route.fulfill({ json: { user: WHOLE } });
  });
}

async function enter(page: Page, path = "/login", mode: "login" | "register" = "login") {
  await page.goto(path);
  if (mode === "register") {
    await page.getByRole("button", { name: "Create an account", exact: true }).click();
  }
  await page.evaluate(() => Object.assign(window, { samePage: true }));
  await page.locator('input[type="email"]').fill(SHORT.email);
  await page.locator('input[type="password"]').fill("made-up-words-1");
  await page.locator('input[type="password"]').press("Enter");
}

const frame = (page: Page) => page.locator(".ph-frame");
const samePage = (page: Page) => page.evaluate(() => "samePage" in window);
const oldLook = (page: Page) => page.evaluate(() => sessionStorage.getItem("old-look"));

for (const mode of ["login", "register"] as const) {
  test(`${mode}: the first page has the account's look, without a reload`, async ({ page }) => {
    await visitor(page, "answers");
    await enter(page, "/login", mode);
    await expect(page).toHaveURL(/\/today$/);
    await expect(frame(page)).toBeVisible();
    expect(await samePage(page)).toBe(true);
    expect(await oldLook(page)).toBeNull();
  });
}

test("/me is slow: the page opens on its placeholders, then in the account's look", async ({
  page,
}) => {
  await visitor(page, "slow");
  await enter(page, "/login?next=/email");
  await expect(page).toHaveURL(/\/email$/, { timeout: 4_000 });
  await expect(page.getByText("Checking session").first()).toBeAttached();
  await expect(frame(page)).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/\/email/);
  expect(await samePage(page)).toBe(true);
  expect(await oldLook(page)).toBeNull();
});

test("/me fails once: still signed in, and the page heals by itself", async ({
  page,
  consoleGuard,
}) => {
  consoleGuard.allow(/status of 503/);
  await visitor(page, "fails");
  await enter(page, "/login?next=/email");
  await expect(
    page.getByRole("heading", { level: 1, name: /Connecting to Klorn again/ }),
  ).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("klorn-token"))).toBe("new-token");
  await expect(frame(page)).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/\/email/);
  expect(await oldLook(page)).toBeNull();
});

test("/me refuses the new session: back to the sign-in, which says why", async ({
  page,
  consoleGuard,
}) => {
  consoleGuard.allow(/status of 401/);
  await visitor(page, "refuses");
  await enter(page, "/login?next=/email");
  await expect(page).toHaveURL(/\/login\?error=session_expired&next=%2Femail$/);
  expect(await page.evaluate(() => localStorage.getItem("klorn-token"))).toBeNull();
  await expect(page.locator('input[type="email"]')).toBeVisible();
});
