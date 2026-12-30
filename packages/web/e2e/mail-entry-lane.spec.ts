import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_ON,
  listMail,
  mailbox,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The first visit to Mail in a tab opens on the first lane with mail. One list
 * is read for it: the default lane's list is not read, shown and emptied first
 * (#2273). Counts that are slow or fail do not hold the list back for long.
 */

const lane = (total: number) => ({ total, unread: total, threads: total });
const COUNTS = {
  counts: { PUSH: lane(2), MEETING: lane(0), QUEUE: lane(2), INFO: lane(0), SILENT: lane(0) },
  source: "gmail",
};

interface Options {
  status?: number;
  /** More of the signed-in user, asked on every read of it. */
  me?: () => Record<string, unknown>;
}

async function openMail(page: Page, { status = 200, me = () => ({}) }: Options = {}) {
  const box = mailbox([listMail("e-1", "Contract renewal"), listMail("e-2", "Delivery date")]);
  await page.setViewportSize(DESKTOP);
  await signIn(page, {
    flags: FLAGS_ON,
    lane: "QUEUE",
    handler: (call) =>
      call.path === "/api/auth/me"
        ? { body: { user: { ...signedInUser(FLAGS_ON), mailV3: true, shellV3: true, ...me() } } }
        : call.path === "/api/today/needs-you"
          ? { body: { items: [], needsYouCount: 0, incomplete: [], generatedAt: "" } }
          : box.handler(call),
  });
  /** The lane of every list read, in order. */
  const reads: (string | null)[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    // The people strip's Queue tile asks for Today's window; the list never does.
    const tile = url.searchParams.get("window") === "today";
    if (url.pathname === "/api/email" && !tile) reads.push(url.searchParams.get("tier"));
  });
  let release = () => {};
  const counted = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/email/lane-counts*", async (route) => {
    await counted;
    await route.fulfill({ status, json: status === 200 ? COUNTS : { error: "Try again." } });
  });
  await page.goto("/email");
  const lanes = page.getByRole("radiogroup", { name: "Lane" });
  await expect(lanes).toBeVisible();
  return { reads, release, lanes, mail: page.getByRole("link", { name: /Contract renewal/ }) };
}

test("one list is read, for the lane Mail opens on", async ({ page }) => {
  const { reads, release, lanes, mail } = await openMail(page);
  await page.waitForTimeout(300);
  expect(reads).toEqual([]);
  release();
  await expect(mail.first()).toBeVisible();
  await expect(lanes.getByRole("radio", { name: /Push/ })).toBeChecked();
  await page.waitForTimeout(500);
  expect(reads).toEqual(["PUSH"]);
});

test("late counts do not hold the list, and do not take it away", async ({ page }) => {
  const { reads, release, lanes, mail } = await openMail(page);
  await expect(mail.first()).toBeVisible({ timeout: 4_000 });
  release();
  await expect(lanes).toContainText("2");
  await page.waitForTimeout(500);
  await expect(mail.first()).toBeVisible();
  await expect(lanes.getByRole("radio", { name: /Queue/ })).toBeChecked();
  expect(reads).toEqual(["QUEUE"]);
});

test("a lane picked while the counts are on their way stays", async ({ page }) => {
  const { reads, release, lanes, mail } = await openMail(page);
  await lanes.getByRole("radio", { name: /Info/ }).click();
  await expect(mail.first()).toBeVisible();
  release();
  await expect(lanes).toContainText("2");
  await page.waitForTimeout(500);
  await expect(lanes.getByRole("radio", { name: /Info/ })).toBeChecked();
  expect(reads).toEqual(["INFO"]);
});

test("All mail, then switched off: the list still has mail", async ({ page }) => {
  let peopleHome = true;
  const { reads, release, lanes, mail } = await openMail(page, { me: () => ({ peopleHome }) });
  release();
  await expect(mail.first()).toBeVisible();
  expect(new Set(reads).size).toBe(1);
  peopleHome = false;
  // The set-up writes its own view on every load: put back the one Mail kept.
  const kept = await page.evaluate(() => sessionStorage.getItem("klorn.mailV2.view") ?? "");
  await page.addInitScript((view) => sessionStorage.setItem("klorn.mailV2.view", view), kept);
  await page.reload();
  await expect(mail.first()).toBeVisible();
  await expect(lanes.getByRole("radio", { checked: true })).toHaveText(/All/);
});
