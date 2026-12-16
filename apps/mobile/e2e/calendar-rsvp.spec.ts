/**
 * Stage 2c: answering an invitation (Accept / Maybe / Decline) in the event
 * detail — routes/calendar-rsvp.ts behind CALENDAR_RSVP_ENABLED.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function phone(
  page: Page,
  path: string,
  options: { width?: number; scenario?: string } = {},
) {
  await page.setViewportSize({ width: options.width ?? 390, height: 844 });
  await openApp(page, path, { insets: "47,0,34,0", scenario: options.scenario });
  await settle(page);
}

const group = (page: Page) => page.getByRole("group", { name: "참석하시나요?" });

test("an invitation takes an answer, and the chosen one stays pressed", async ({ page }) => {
  await phone(page, "/calendar/evt-offsite");
  const answers = group(page);
  await expect(answers.getByRole("button")).toHaveCount(3);
  for (const name of ["참석", "미정", "불참"]) {
    await expect(answers.getByRole("button", { name, exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  }
  await expect(page.getByRole("status").filter({ hasText: "메일을 보내지 않아요" })).toBeVisible();

  await answers.getByRole("button", { name: "참석", exact: true }).click();
  await expect(answers.getByRole("button", { name: "참석", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("status").filter({ hasText: "참석(으)로 답했어요" })).toBeVisible();

  await answers.getByRole("button", { name: "미정", exact: true }).click();
  await expect(answers.getByRole("button", { name: "미정", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(answers.getByRole("button", { name: "참석", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

test("decline asks once more, can be cancelled, and then leaves the calendar", async ({ page }) => {
  await phone(page, "/calendar/evt-offsite");
  const answers = group(page);
  await answers.getByRole("button", { name: "불참", exact: true }).click();
  // First tap only asks.
  await expect(answers.getByRole("button", { name: "초대 거절하기" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "한 번 더 누르면" })).toBeVisible();
  await answers.getByRole("button", { name: "취소" }).click();
  await expect(answers.getByRole("button", { name: "불참", exact: true })).toBeVisible();

  await answers.getByRole("button", { name: "불참", exact: true }).click();
  await answers.getByRole("button", { name: "초대 거절하기" }).click();
  // The decline removed the event: back on the calendar, and it is gone.
  await expect(page).toHaveURL(/\/calendar(\?|$)/);
  await expect(group(page)).toHaveCount(0);
  const declined = await page.evaluate(() => [
    ...(window as unknown as { __klornHubMock: { declined: Set<string> } }).__klornHubMock.declined,
  ]);
  expect(declined).toEqual(["evt-offsite"]);
});

test("no answer buttons on a linked calendar's event or one the user is not invited to", async ({
  page,
}) => {
  for (const id of ["evt-investor", "evt-doctor"]) {
    await phone(page, `/calendar/${id}`);
    await expect(page.locator(".event-detail__title")).toBeVisible();
    await expect(group(page)).toHaveCount(0);
  }
});

test("while the flag is off (404) the detail shows no answer buttons", async ({ page }) => {
  await phone(page, "/calendar/evt-offsite", { scenario: "featuresOff" });
  await expect(page.locator(".event-detail__title")).toHaveText("분기 오프사이트 킥오프");
  await expect(group(page)).toHaveCount(0);
});

test("320pt: the three answers fit and are at least 44pt tall", async ({ page }) => {
  await phone(page, "/calendar/evt-offsite", { width: 320 });
  const boxes = await group(page)
    .getByRole("button")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
  expect(boxes).toHaveLength(3);
  for (const box of boxes) {
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.right).toBeLessThanOrEqual(320);
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
