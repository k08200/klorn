import {
  DESKTOP,
  expect,
  FLAGS_OFF,
  type Handler,
  mailbox,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Settings fields that showed only a placeholder have an accessible name, so a
 * screen reader says what they are after the user has typed (#1557). Every API
 * call mocked.
 */

const REPLIES: Record<string, unknown> = {
  "/api/auth/me": { user: signedInUser(FLAGS_OFF) },
  "/api/teams": { teams: [] },
  "/api/email/rules/pins": { pins: [] },
  "/api/keys": { keys: [] },
  "/api/mcp-oauth/grants": { apps: [] },
};

test.use({ viewport: DESKTOP });

for (const [path, names] of [
  ["/settings/team", ["Team name (e.g. AX team)", "Member emails, comma-separated"]],
  ["/settings/lanes", ["Rules"]],
  ["/settings/integrations", ["Name"]],
] as const) {
  test(`${path} names its text fields`, async ({ page }) => {
    const box = mailbox([]);
    const handler: Handler = (call) =>
      call.path in REPLIES ? { body: REPLIES[call.path] } : box.handler(call);
    await signIn(page, { flags: FLAGS_OFF, handler });
    await page.goto(path);
    for (const name of names) {
      const field = page.getByRole("textbox", { name, exact: true });
      await field.fill("something typed");
      await expect(field).toHaveAccessibleName(name);
      await expect(field).toHaveValue("something typed");
    }
  });
}
