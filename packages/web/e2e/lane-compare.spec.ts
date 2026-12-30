import type { LaneBesideResponse } from "@klorn/contract";
import {
  expect,
  FLAGS_ON,
  mailbox,
  PHONE,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/** /lane-compare (LANE_BESIDE_V2): a link and two lanes per mail, no mail text. All mocked. */

const LIST: LaneBesideResponse = {
  items: [
    { emailId: "e-1", receivedAt: "2026-12-10T05:05:00Z", v2: "PUSH", v3: "QUEUE", yours: null },
    { emailId: "e-2", receivedAt: "2026-12-09T01:30:00Z", v2: "QUEUE", v3: "INFO", yours: "INFO" },
  ],
  days: 14,
  truncated: false,
};
const TITLE = { en: "Lane trial", ko: "레인 시험", zh: "分类试验" };

test.use({ viewport: PHONE, timezoneId: "Asia/Seoul" });

for (const lang of ["en", "ko", "zh"] as const) {
  test(`lists the differing mails by link (${lang})`, async ({ page }) => {
    const box = mailbox([], (call) => {
      if (call.path === "/api/auth/me") return { body: { user: signedInUser(FLAGS_ON) } };
      return call.path === "/api/lane-beside" ? { body: LIST } : undefined;
    });
    await signIn(page, { flags: FLAGS_ON, lang, handler: box.handler });
    await page.goto("/lane-compare");
    await expect(page.getByRole("heading", { level: 1, name: TITLE[lang] })).toBeVisible();
    const links = page.getByRole("main").locator('a[href^="/email/e-"]');
    await expect(links).toHaveCount(2);
    await expect(links.first()).toHaveAttribute("href", "/email/e-1?markRead=false");
    await expect(links.nth(1).locator("[data-lane]")).toHaveCount(3);
    for (const link of await links.all()) {
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await shot(page, `lane-compare-${lang}`);
  });
}

test("says the page is not open when the server has no such route", async ({
  page,
  consoleGuard,
}) => {
  consoleGuard.allow(/404/);
  const box = mailbox([], (call) => {
    if (call.path === "/api/auth/me") return { body: { user: signedInUser(FLAGS_ON) } };
    return call.path === "/api/lane-beside" ? { status: 404, body: {} } : undefined;
  });
  await signIn(page, { flags: FLAGS_ON, lang: "en", handler: box.handler });
  await page.goto("/lane-compare");
  await expect(page.getByText("This page is not open for your account.")).toBeVisible();
});
