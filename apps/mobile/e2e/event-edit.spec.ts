/**
 * Edit and Delete on an event's page (VITE_EVENT_EDIT): nothing is written
 * before Save / Delete event, only the changed fields go out, and a linked
 * calendar's event or an invitation is not editable.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
});

const written = (page: Page) =>
  page.evaluate(() => {
    const s = (
      window as unknown as {
        __klornHubMock: { edited: Map<string, unknown>; deletedEvents: Set<string> };
      }
    ).__klornHubMock;
    return { edited: Object.fromEntries(s.edited), deleted: [...s.deletedEvents] };
  });

const NOTHING = { edited: {}, deleted: [] };

test("an edit sends only what changed and shows on the event", async ({ page }) => {
  await openApp(page, "/calendar/evt-doctor");
  await settle(page);
  await page.getByRole("button", { name: "수정", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "일정 수정" });
  await expect(sheet.getByLabel("제목")).toHaveValue("병원 예약");
  await expect(sheet.getByLabel("시작", { exact: true })).toHaveValue("10:30");
  await sheet.getByLabel("종료", { exact: true }).fill("09:00");
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("종료 시간이 시작보다 뒤여야 해요.");
  expect(await written(page)).toEqual(NOTHING);
  await sheet.getByLabel("종료", { exact: true }).fill("11:30");
  await sheet.getByLabel("제목").fill("치과 예약");
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "치과 예약" })).toBeVisible();
  expect((await written(page)).edited).toEqual({ "evt-doctor": { title: "치과 예약" } });
});

test("a moved event shows its new days, here and on the calendar", async ({ page }) => {
  await openApp(page, "/calendar/evt-doctor");
  await settle(page);
  await page.getByRole("button", { name: "수정", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "일정 수정" });
  await sheet.getByRole("switch", { name: "종일" }).click();
  await sheet.getByLabel("시작 날짜").fill("2026-10-20");
  // The end comes along, then the user makes it longer.
  await expect(sheet.getByLabel("종료 날짜")).toHaveValue("2026-10-20");
  await sheet.getByLabel("종료 날짜").fill("2026-10-22");
  await sheet.getByRole("button", { name: "저장" }).click();
  await expect(page.locator(".event-detail__when")).toContainText(/10월 20일.*10월 22일/);
  await page.locator(".detail-back").click();
  await expect(page.getByRole("link", { name: "병원 예약" })).toBeVisible();
  await expect(page.getByRole("button", { name: /10월 20일/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("delete asks first, then takes the event off the calendar", async ({ page }) => {
  await openApp(page, "/calendar/evt-doctor");
  await settle(page);
  await page.getByRole("button", { name: "삭제", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "이 일정을 삭제할까요?" });
  await expect(sheet).toContainText("병원 예약");
  await sheet.getByRole("button", { name: "취소" }).click();
  expect(await written(page)).toEqual(NOTHING);
  await page.getByRole("button", { name: "삭제", exact: true }).click();
  await sheet.getByRole("button", { name: "일정 삭제" }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole("status").filter({ hasText: "일정을 삭제했어요" })).toBeVisible();
  expect((await written(page)).deleted).toEqual(["evt-doctor"]);
});

test("a linked calendar's event has neither, an invitation no Edit", async ({ page }) => {
  await openApp(page, "/calendar/evt-investor");
  await settle(page);
  await expect(page.getByRole("heading", { name: /투자사 미팅/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "수정", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "삭제", exact: true })).toHaveCount(0);
  await openApp(page, "/calendar/evt-offsite");
  await settle(page);
  await expect(page.getByRole("button", { name: "삭제", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "수정", exact: true })).toHaveCount(0);
});

test("a lost answer says it is unknown, and the event is read again", async ({ page }) => {
  await openApp(page, "/calendar/evt-doctor", { scenario: "eventLost" });
  await settle(page);
  await page.getByRole("button", { name: "수정", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "일정 수정" });
  await edit.getByLabel("제목").fill("치과 예약");
  await edit.getByRole("button", { name: "저장" }).click();
  await expect(edit.getByRole("alert")).toHaveText(/처리됐는지 알 수 없어요/);
  await edit.getByRole("button", { name: "취소" }).click();
  await expect(page.getByRole("heading", { name: "치과 예약" })).toBeVisible();
  // A delete whose answer was lost: trying again finds it gone, which is what was asked.
  await page.getByRole("button", { name: "삭제", exact: true }).click();
  const remove = page.getByRole("dialog", { name: "이 일정을 삭제할까요?" });
  await remove.getByRole("button", { name: "일정 삭제" }).click();
  await expect(remove.getByRole("alert")).toHaveText(/처리됐는지 알 수 없어요/);
  await remove.getByRole("button", { name: "일정 삭제" }).click();
  await expect(page).toHaveURL(/\/calendar$/);
});

test("no Edit unless the server says the event is not an invitation", async ({ page }) => {
  // rsvpDown: the question fails. featuresOff: CALENDAR_RSVP_ENABLED is off.
  for (const scenario of ["rsvpDown", "featuresOff"]) {
    await openApp(page, "/calendar/evt-doctor", { scenario });
    await settle(page);
    await expect(page.getByRole("button", { name: "삭제", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "수정", exact: true })).toHaveCount(0);
  }
});

test("a past invitation has no Edit and no question", async ({ page }) => {
  // Not the calendar: it would remember the event as it was.
  await openApp(page, "/settings");
  await settle(page);
  await page.evaluate(() => {
    const s = (window as unknown as { __klornHubMock: { edited: Map<string, unknown> } })
      .__klornHubMock;
    s.edited.set("evt-offsite", {
      startTime: "2026-10-15T01:00:00.000Z",
      endTime: "2026-10-15T02:00:00.000Z",
    });
    history.pushState(null, "", "/calendar/evt-offsite");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await settle(page);
  await expect(page.locator(".event-detail__when")).toContainText("10월 15일");
  await expect(page.getByRole("button", { name: "삭제", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "수정", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "수락" })).toHaveCount(0);
});

test("a save on its way cannot be sent again by reopening the sheet", async ({ page }) => {
  await openApp(page, "/calendar/evt-doctor");
  await settle(page);
  await page.evaluate(() => {
    const w = window as unknown as { __klornHoldEvent: Promise<void>; __release: () => void };
    w.__klornHoldEvent = new Promise((r) => {
      w.__release = r;
    });
  });
  await page.getByRole("button", { name: "수정", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "일정 수정" });
  await sheet.getByLabel("제목").fill("치과 예약");
  await sheet.getByRole("button", { name: "저장" }).click();
  await sheet.getByRole("button", { name: "취소" }).click();
  await expect(sheet).toHaveCount(0);
  await page.getByRole("button", { name: "수정", exact: true }).click();
  await expect(sheet.getByLabel("제목")).toHaveValue("치과 예약");
  await expect(sheet.locator('button[type="submit"]')).toBeDisabled();
  await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "치과 예약" })).toBeVisible();
  const sent = await page.evaluate(
    () => (window as unknown as { __klornHubMock: { patches: number } }).__klornHubMock.patches,
  );
  expect(sent).toBe(1);
});
