import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_OFF,
  type Handler,
  PHONE,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Calendar v2 opens on the view the user picked last (#2115), per device and
 * separately for a phone-width calendar. Every API call mocked.
 */

const handler: Handler = (call) => {
  if (call.path === "/api/auth/me") {
    return { body: { user: { ...signedInUser(FLAGS_OFF), calendarV2: true } } };
  }
  if (call.path === "/api/calendar") return { body: { events: [] } };
  if (call.path === "/api/calendar/calendars") return { body: { accounts: [], defaultRef: null } };
  if (call.path === "/api/calendar/next") {
    return { body: { now: new Date().toISOString(), timeZone: "UTC", events: [] } };
  }
  return undefined;
};

const views = (page: Page) => page.getByRole("radiogroup", { name: "Calendar view" });
const view = (page: Page, name: string) => views(page).getByRole("radio", { name, exact: true });

test("the picked view survives a reload; a phone width keeps its own", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signIn(page, { flags: FLAGS_OFF, handler });
  await page.goto("/calendar");
  await expect(view(page, "Week")).toBeChecked();
  await view(page, "Month").click();
  await expect(view(page, "Month")).toBeChecked();
  await page.reload();
  await expect(view(page, "Month")).toBeChecked();

  await page.setViewportSize(PHONE);
  await page.reload();
  await expect(views(page)).toBeVisible();
  await expect(view(page, "Month")).not.toBeChecked();
});
