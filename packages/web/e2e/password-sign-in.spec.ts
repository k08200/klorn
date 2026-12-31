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
type Me = "answers" | "slow" | "fails";

/** /me of the new session: the first answer as asked, every later one whole. */
async function visitor(
  page: Page,
  first: Me,
  whole: Record<string, unknown> = WHOLE,
  later: Promise<void> = Promise.resolve(),
) {
  const box = mailbox([listMail("m-1", "Hello there")], (call) =>
    call.path === "/api/auth/login" || call.path === "/api/auth/register"
      ? { body: { token: "new-token", user: SHORT } }
      : undefined,
  );
  await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  // Signed out, but only before the first page.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("visited")) return;
    sessionStorage.setItem("visited", "1");
    localStorage.removeItem("klorn-token");
  });
  let asked = 0;
  await page.route("**/api/auth/me", async (route) => {
    asked += 1;
    if (asked === 1 && first === "fails") {
      return route.fulfill({ status: 503, json: { error: "later" } });
    }
    if (asked === 1 && first === "slow") await new Promise((done) => setTimeout(done, 8_000));
    if (asked > 1) await later;
    // The slow answer comes to a page that no longer waits for it.
    await route.fulfill({ json: { user: whole } }).catch(() => {});
  });
  return () => asked;
}

async function enter(page: Page, path = "/login", mode: "login" | "register" = "login") {
  await page.goto(path);
  if (mode === "register")
    await page.getByRole("button", { name: "Create an account", exact: true }).click();
  await page.evaluate(() => Object.assign(window, { samePage: true }));
  await page.locator('input[type="email"]').fill(SHORT.email);
  await page.locator('input[type="password"]').fill("made-up-words-1");
  await page.locator('input[type="password"]').press("Enter");
}

const frame = (page: Page) => page.locator(".ph-frame");
const samePage = (page: Page) => page.evaluate(() => "samePage" in window);

for (const mode of ["login", "register"] as const) {
  test(`${mode}: the first page has the account's look, without a reload`, async ({ page }) => {
    const asked = await visitor(page, "answers");
    await enter(page, "/login", mode);
    await expect(page).toHaveURL(/\/today$/);
    await expect(frame(page)).toBeVisible();
    expect(await samePage(page)).toBe(true);
    expect(asked()).toBe(1);
  });
}

for (const first of ["slow", "fails"] as const) {
  test(`/me ${first} once: signed in all the same, and the look follows by itself`, async ({
    page,
    consoleGuard,
  }) => {
    if (first === "fails") consoleGuard.allow(/status of 503/);
    await visitor(page, first);
    const from = Date.now();
    await enter(page, "/login?next=/email");
    await expect(page).toHaveURL(/\/email$/);
    // The wait at the button is three seconds at most.
    expect(Date.now() - from).toBeLessThan(6_000);
    await expect(frame(page)).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/email$/);
    expect(await samePage(page)).toBe(true);
  });
}

test("a late look waits until nobody is typing, and sends nobody away", async ({
  page,
  consoleGuard,
}) => {
  consoleGuard.allow(/status of 503/);
  let answer = () => {};
  const typed = new Promise<void>((done) => {
    answer = done;
  });
  const noMailbox = { ...WHOLE, googleConnected: false, hasAnyMailSource: false };
  const asked = await visitor(page, "fails", noMailbox, typed);
  await enter(page, "/login?next=/email");
  await expect(page).toHaveURL(/\/email$/);
  const search = page.getByRole("textbox", { name: /^Search mail/ });
  await search.fill("invoice");
  await expect.poll(asked).toBe(2);
  answer();
  await page.waitForTimeout(2_500);
  await expect(search).toHaveValue("invoice");
  await expect(frame(page)).toHaveCount(0);
  await search.fill("");
  await search.blur();
  await expect(frame(page)).toBeVisible();
  await expect(page).toHaveURL(/\/email/);
  expect(await samePage(page)).toBe(true);
});
