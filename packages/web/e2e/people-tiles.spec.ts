import {
  expect,
  FLAGS_ON,
  mailbox,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/** The strip's tiles for approvals and accounts: how many must never be cut off. */

test.use({ serviceWorkers: "block", viewport: { width: 1202, height: 832 } });

const row = (kind: "approval" | "account", i: number) => ({
  id: `${kind}:${i}`,
  kind,
  sourceId: `${kind}-${i}`,
  title: "Something",
  why: "",
  inboxAccountId: null,
  inboxLabel: null,
  primaryAction: "review",
  href: "/today",
  at: null,
  overdue: false,
});

for (const lang of ["en", "ko", "zh"] as const) {
  for (const path of ["/today", "/email"]) {
    test(`the number shows whole, ${lang}, ${path}`, async ({ page }) => {
      const items = Array.from({ length: 12 }, (_, i) => [
        row("approval", i),
        row("account", i),
      ]).flat();
      const me = { ...signedInUser(FLAGS_ON), mailV3: true, shellV3: true, peopleHome: true };
      const box = mailbox([], (call) => {
        if (call.path === "/api/auth/me") return { body: { user: me } };
        if (call.path === "/api/today/needs-you") {
          return { body: { items, needsYouCount: 24, incomplete: [], generatedAt: "" } };
        }
        return undefined;
      });
      await signIn(page, { flags: FLAGS_ON, lang, handler: box.handler });
      await page.goto(path);
      const names = page.locator(".ph-tile .ph-name").filter({ hasText: "12" });
      await expect(names).toHaveCount(2);
      await shot(page, `tiles-${lang}-${path.slice(1)}`);
      const cut = await names.evaluateAll((all) =>
        all.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent),
      );
      expect(cut).toEqual([]);
    });
  }
}
