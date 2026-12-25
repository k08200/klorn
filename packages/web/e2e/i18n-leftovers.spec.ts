import {
  DESKTOP,
  expect,
  FLAGS_OFF,
  type Handler,
  listMail,
  mailbox,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * Labels that stayed English in every language (#1546): the calendar's day
 * names and untitled events, the voice button, the chat subtitle and the
 * sender's trust. Opened here in Korean; every API call mocked.
 */

test.use({ viewport: DESKTOP });

/** Noon today, so the event is in the month the calendar opens on. */
function noonToday(): { startTime: string; endTime: string } {
  const start = new Date();
  start.setUTCHours(12, 0, 0, 0);
  return {
    startTime: start.toISOString(),
    endTime: new Date(start.getTime() + 3_600_000).toISOString(),
  };
}

const EVENT = { id: "ev-1", title: "", allDay: false, location: null, ...noonToday() };

const handler: Handler = (call) => {
  if (call.path === "/api/calendar") return { body: { events: [EVENT] } };
  if (call.path === "/api/auth/me") {
    return { body: { user: { ...signedInUser(FLAGS_OFF), mailV2: false, timezone: "UTC" } } };
  }
  return mailbox([
    listMail("e-1", "Your receipt", {
      trust: { badge: "reliable", score: 0.9, label: "9 of 10 on time" },
    }),
  ]).handler(call);
};

test("calendar: a day's name, an untitled event and the voice button", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { webkitSpeechRecognition: class {} });
  });
  await signIn(page, { flags: FLAGS_OFF, handler, lang: "ko" });
  await page.goto("/calendar");
  await expect(page.getByRole("button", { name: /요일, 일정 1개$/ })).toBeVisible();
  await expect(page.locator('a[title$="제목 없음"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "음성으로 말하기" }).first()).toBeVisible();
});

test("chat: the subtitle", async ({ page }) => {
  await signIn(page, { flags: FLAGS_OFF, handler, lang: "ko" });
  await page.goto("/chat");
  await expect(page.getByText("메일, 캘린더, 브리핑에 대해 물어보세요")).toBeVisible();
});

test("mail list: the sender's trust", async ({ page }) => {
  await signIn(page, { flags: FLAGS_OFF, handler, lang: "ko" });
  await page.goto("/email");
  await expect(
    page.getByRole("img", { name: "신뢰도: 믿을 만함. 9 of 10 on time" }).first(),
  ).toBeVisible();
});
