import type { Page } from "@playwright/test";
import {
  expect,
  type Handler,
  horizontalOverflow,
  type Lang,
  shot,
  signedInUser,
  signIn,
  type Theme,
  test,
} from "./support/mail-cleanup";
import { NOW, STATES_ON, statesBox, TIME_ZONE } from "./support/mail-states";
import { openPlayground } from "./support/playground";

/** Mail with the four states: every API call is mocked, with made-up mail. */

test.use({ timezoneId: TIME_ZONE, deviceScaleFactor: 2 });

async function open(
  page: Page,
  options: {
    width?: number;
    height?: number;
    lang?: Lang;
    theme?: Theme;
    path?: string;
    /** What stands on the screen once it is ready. */
    ready?: string;
    user?: Record<string, unknown>;
    handler?: Handler;
    late?: boolean;
  } = {},
) {
  const { width = 390, height = 844, lang = "ko", theme = "light", path = "/email" } = options;
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(NOW);
  const box = statesBox(
    (call) =>
      options.user && call.path === "/api/auth/me"
        ? { body: { user: { ...signedInUser(STATES_ON), ...options.user } } }
        : options.handler?.(call),
    { late: options.late },
  );
  const mock = await signIn(page, { flags: STATES_ON, lang, theme, handler: box.handler });
  await page.goto(path);
  await page.addStyleTag({ content: "nextjs-portal { display: none }" });
  await expect(page.getByTestId(options.ready ?? "matter-row").first()).toBeVisible({
    timeout: 20_000,
  });
  return mock;
}
const rows = (page: Page) => page.getByTestId("matter-row");
/** Every word on a face stands whole, inside its face. */
async function nothingCut(page: Page) {
  const cut = await page
    .getByTestId("people-face")
    .evaluateAll((faces) =>
      faces.flatMap((face) =>
        [...face.querySelectorAll<HTMLElement>(".ph-person-text > span")]
          .filter(
            (line) =>
              line.scrollWidth > line.clientWidth + 1 ||
              line.scrollHeight > line.clientHeight + 1 ||
              line.getBoundingClientRect().bottom >
                (face.closest(".ph-strip")?.getBoundingClientRect().bottom ?? 0),
          )
          .map((line) => line.textContent),
      ),
    );
  expect(cut).toEqual([]);
}
const state = (page: Page, name: RegExp) => page.getByRole("radio", { name });

test("opens on what is mine, late first, with the reason on every row", async ({ page }) => {
  await open(page);
  await expect(state(page, /내 일/)).toBeChecked();
  await expect(state(page, /내 일/)).toContainText("4");
  await expect(rows(page).first()).toContainText("한도윤");
  await expect(rows(page).first()).toContainText("하루 지남");
  await expect(rows(page).nth(1)).toContainText("오늘 오후 6시까지");
  await expect(page.getByRole("heading", { name: "아직 정리 전 2" })).toBeVisible();
  await shot(page, "states-mail-390");
});

test("the last row stands clear of the bar at the foot", async ({ page }) => {
  await open(page, { height: 640 });
  await rows(page).first().hover();
  await page.mouse.wheel(0, 4000);
  const foot = page.getByTestId("bottom-tabs");
  await expect
    .poll(async () => {
      const [row, bar] = [await rows(page).last().boundingBox(), await foot.boundingBox()];
      return (bar?.y ?? 0) - ((row?.y ?? 0) + (row?.height ?? 0));
    })
    .toBeGreaterThan(8);
  await shot(page, "states-mail-390-end");
});

for (const width of [390, 1280]) {
  test(`the bar and the title share the rows' edges at ${width}px`, async ({ page }) => {
    await open(page, { width });
    const bar = await page.getByRole("radiogroup").boundingBox();
    const title = await page.getByRole("heading", { level: 1 }).first().boundingBox();
    const time = await rows(page).first().locator("time").boundingBox();
    expect(Math.abs((bar?.x ?? 0) - (title?.x ?? 99)), `left at ${width}`).toBeLessThan(1);
    const right = (box: typeof bar) => (box ? box.x + box.width : 0);
    expect(Math.abs(right(bar) - right(time)), `right at ${width}`).toBeLessThan(1);
  });
}

test("Done moves the row and the number, and its undo puts both back", async ({ page }) => {
  const mock = await open(page, { width: 1280, height: 860 });
  await rows(page).first().hover();
  await rows(page).first().getByRole("button", { name: "끝", exact: true }).click();
  await expect(page.getByText("끝으로 옮겼어요")).toBeVisible();
  await expect(state(page, /내 일/)).toContainText("3");
  await expect(rows(page).first()).toContainText("서지안");
  await shot(page, "states-moved-1280");
  expect(mock.calls.some((call) => call.path.endsWith("/archive"))).toBe(false);
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expect(state(page, /내 일/)).toContainText("4");
  await expect(rows(page).first()).toContainText("한도윤");
});

test("only-to-see keeps adverts and parcels in one line each", async ({ page }) => {
  await open(page);
  await state(page, /보기만/).click();
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByRole("button", { name: /광고 3개/ })).toBeVisible();
  await expect(page.getByText("아직 정리 전")).toHaveCount(0);
  await shot(page, "states-see-390");
  await page.getByRole("button", { name: /오고 있는 택배 2개/ }).click();
  await expect(rows(page)).toHaveCount(5);
});

for (const lang of ["ko", "en", "zh"] as const) {
  for (const width of [320, 360, 390, 768, 1280]) {
    test(`fits ${width}px in ${lang}`, async ({ page }) => {
      await open(page, { width, lang, theme: width === 390 ? "dark" : "light" });
      expect(await horizontalOverflow(page)).toBe(0);
      const cut = await page
        .getByRole("radiogroup")
        .getByRole("radio")
        .evaluateAll((all) =>
          all
            .flatMap((one) => [one, ...one.querySelectorAll("*")])
            .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
            .map((el) => el.textContent),
        );
      expect(cut).toEqual([]);
      if (width === 390) await shot(page, `states-mail-390-${lang}-dark`);
    });
  }
}

test("mail written first and unanswered stands under Waiting, in the number too", async ({
  page,
}) => {
  await open(page);
  await expect(state(page, /기다림/)).toHaveAccessibleName(/3/);
  await state(page, /기다림/).click();
  await expect(rows(page)).toHaveCount(2);
  const sent = page.getByTestId("sent-row");
  await expect(sent).toContainText("물어봤어요");
  await shot(page, "states-waiting-390");
  await sent.first().click();
  await expect(page.getByRole("article", { name: /오하늘/ })).toBeVisible({ timeout: 20_000 });
});

test("the list stands beside the mail from 840px", async ({ page }) => {
  await open(page, { width: 1280, height: 860 });
  await shot(page, "states-mail-1280");
});

const openMail = (page: Page, id: string, width = 390, height = 844) =>
  open(page, { width, height, path: `/email/${id}`, ready: "state-card" });

test("an open mail says where it stands, by when and why", async ({ page }) => {
  await openMail(page, "lunch");
  const card = page.getByTestId("state-card");
  await expect(card).toContainText("내 일");
  await expect(card).toContainText("오늘 오후 6시까지");
  await expect(card).toContainText("수량을 정해서 답하면 돼요");
  await expect(card).toContainText("메일에서");
  await expect(page.getByTestId("prepared-reply")).toBeVisible();
  expect(await horizontalOverflow(page)).toBe(0);
  await shot(page, "states-open-390");
});

test("a prepared reply decides nothing: its blanks are the owner's to fill", async ({ page }) => {
  const mock = await openMail(page, "lunch", 1280, 1000);
  const ready = page.getByTestId("prepared-reply");
  await expect(ready.getByLabel("수량", { exact: true })).toHaveValue("");
  await shot(page, "states-open-1280");
  const send = ready.getByRole("button", { name: "확인하고 보내기" });
  await expect(send).toHaveAttribute("aria-disabled", "true");
  await expect(ready).toContainText("빈칸을 채우면 보낼 수 있어요");
  await send.click({ force: true });
  await expect(ready.getByRole("alert")).toBeVisible();
  await expect(ready.getByLabel("수량", { exact: true })).toBeFocused();
  await ready.getByLabel("수량", { exact: true }).fill("20개");
  await ready.getByLabel("채식 도시락").fill("3개");
  await ready.getByRole("button", { name: "확인하고 보내기" }).click();
  await expect(page.locator("#email-reply-body")).toHaveValue(/수량: 20개\n채식 도시락: 3개/);
  expect(mock.calls.some((call) => call.path === "/api/email/send")).toBe(false);
});

test("the state moves from the open mail, and back", async ({ page }) => {
  await openMail(page, "lunch", 1280, 860);
  const card = page.getByTestId("state-card");
  await card.getByRole("button", { name: /다른 상태로/ }).click();
  await shot(page, "states-open-menu-1280");
  await page.getByRole("menuitemradio", { name: "기다림" }).click();
  await expect(page.getByText("기다림으로 옮겼어요")).toBeVisible();
  await expect(card).toContainText("기다림");
  await expect(page.getByTestId("prepared-reply")).toHaveCount(0);
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expect(card).toContainText("내 일");
});

test("the way back names the place one came from", async ({ page }) => {
  await open(page, { width: 390, height: 844 });
  await page.getByTestId("matter-row").getByRole("link").first().click();
  await expect(page.locator('[data-float="back"]')).toContainText("메일 · 내 일");
});

test("a mail in doubt warns first and has no reply ready", async ({ page }) => {
  await openMail(page, "fake");
  await expect(page.getByTestId("state-card")).toContainText("링크를 누르지 마세요");
  await expect(page.getByTestId("prepared-reply")).toHaveCount(0);
  await expect(page.getByText(/AI 정리|아직 이 메일을/)).toHaveCount(0);
  await shot(page, "states-open-caution-390");
});

test("a mail Klorn could not decide asks once, with the four states as buttons", async ({
  page,
}) => {
  await openMail(page, "doubt");
  const card = page.getByTestId("state-card");
  const question = card.getByRole("group", { name: "이 메일은 어디에 두면 될까요?" });
  await expect(question.getByRole("button")).toHaveText(["내 일", "기다림", "보기만", "끝"]);
  for (const button of await question.getByRole("button").all()) {
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByText("아직 이 메일을 읽지 않았어요")).toHaveCount(0);
  await shot(page, "states-open-ask-390");
  await question.getByRole("button", { name: "내 일" }).click();
  await expect(page.getByText("그대로 두었어요")).toBeVisible();
  await expect(question).toHaveCount(0);
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expect(question).toBeVisible();
});

test("a mail placed by an earlier move says so, and is taken back for good", async ({ page }) => {
  const mock = await openMail(page, "placed");
  const card = page.getByTestId("state-card");
  await expect(card).toContainText("전에 이 보낸 사람의 메일을 옮긴 대로 뒀어요");
  const no = card.getByRole("button", { name: "이번엔 아니에요" });
  expect((await no.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await shot(page, "states-open-learned-390");
  await no.click();
  await expect(card).toContainText("내 답이 필요해요");
  await expect(no).toHaveCount(0);
  expect(mock.calls.some(({ path }) => path.endsWith("/state/not-this"))).toBe(true);
});

for (const width of [390, 1280]) {
  test(`Settings lists what was learned, each to forget and back, at ${width}px`, async ({
    page,
  }) => {
    await open(page, { width, path: "/settings/lanes", ready: "learned-panel" });
    const things = page.getByTestId("learned-thing");
    await expect(things).toHaveCount(3);
    await expect(things.first()).toContainText("이런 메일: 읽기만 하면 돼요");
    await expect(things.first()).toContainText("보기만");
    await expect(things.last()).toContainText("Klorn이 판단하기 어려웠던 메일");
    await page.getByTestId("learned-panel").scrollIntoViewIfNeeded();
    expect(await horizontalOverflow(page)).toBe(0);
    await shot(page, `states-learned-${width}`);
    await things.first().getByRole("button", { name: /잊기/ }).click();
    await expect(things.first()).toContainText("잊었어요");
    await things
      .first()
      .getByRole("button", { name: /되돌리기/ })
      .click();
    await expect(things.first()).toContainText("이런 메일");
  });
}

test.describe("Without a working account", () => {
  const providers: Handler = (call) =>
    call.path === "/api/providers/available"
      ? { body: { providers: [{ provider: "GOOGLE", kind: "oauth" }] } }
      : undefined;

  test("a new person is led to connecting, and nobody is said to wait or not", async ({ page }) => {
    await open(page, {
      path: "/today",
      user: { hasAnyMailSource: false, googleConnected: false, onboardingV2: true },
      handler: providers,
      ready: "onboarding-connect",
    });
    await expect(page).toHaveURL(/\/onboarding/);
    await expect(page.getByText(/PUSH|MEETING|QUEUE|레인/)).toHaveCount(0);
    await expect(page.getByText("내 일, 기다림, 보기만, 끝")).toBeVisible();
    await shot(page, "states-connect-390");
    await page.getByRole("button", { name: "나중에 하기" }).click();
    await expect(page.getByRole("heading", { name: "첫 계정을 연결하세요" })).toBeVisible();
    await expect(page.getByTestId("people-headline")).toHaveCount(0);
  });

  test("a lost Google connection keeps the mail and asks to reconnect", async ({ page }) => {
    await open(page, {
      path: "/today",
      user: { hasAnyMailSource: false, googleConnected: false, googleNeedsReconnect: true },
      ready: "people-home",
    });
    const banner = page.getByTestId("google-reconnect-banner");
    await expect(banner).toContainText("다시 연결");
    await expect(banner).toBeInViewport();
    await expect(page.getByText("첫 계정을 연결하세요")).toHaveCount(0);
    await expect(page.getByTestId("people-face")).toHaveCount(6);
    await shot(page, "states-home-reconnect-390");
    await page.goto("/email");
    await expect(rows(page).first()).toBeVisible();
  });
});

test.describe("Home", () => {
  test("who did not answer in time is mine again, in the same number", async ({ page }) => {
    await open(page, { path: "/today", ready: "people-home", late: true });
    await expect(page.getByTestId("people-headline")).toContainText("내 일 5개 있어요");
    const mine = page.locator(".ph-group").first();
    await expect(mine.getByTestId("people-face")).toHaveCount(5);
    await expect(mine).toContainText("문가온");
    await page.goto("/email");
    const sent = page.getByTestId("sent-row");
    await expect(sent).toContainText("다시 물어볼까요?");
    await expect(state(page, /내 일/)).toContainText("5");
    await shot(page, "states-mail-late-390");
  });

  const home = (page: Page, width = 390, lang: Lang = "ko", theme: Theme = "light") =>
    open(page, { width, height: 844, lang, theme, path: "/today", ready: "people-home" });

  test("says the number of Mail once: the faces are the list, the day is under them", async ({
    page,
  }) => {
    await home(page);
    await expect(page.getByTestId("people-headline")).toContainText("내 일 4개 있어요");
    await expect(page.getByTestId("people-face")).toHaveCount(6);
    await expect(rows(page)).toHaveCount(0);
    for (const subject of ["사무실 열쇠 돌려받기", "봄 행사 도시락 견적"]) {
      await expect(page.getByText(subject)).toHaveCount(1);
    }
    await nothingCut(page);
    await expect(page.locator(".ph-reason").first()).toHaveCSS("color", "rgb(227, 236, 255)");
    await expect(page.getByText("한강 산책").last()).toBeVisible();
    await expect(page.locator("main").getByText("보기만 8개")).toBeVisible();
    expect(await horizontalOverflow(page)).toBe(0);
    await shot(page, "states-home-390");
    await page.locator("main").getByText("보기만 8개").click();
    await expect(state(page, /보기만/)).toBeChecked();
  });

  test("a face opens the mail on a phone, and someone waited for opens in place", async ({
    page,
  }) => {
    await home(page);
    await page.getByTestId("people-face").filter({ hasText: "이가람" }).click();
    await expect(page.getByRole("article", { name: /이가람/ })).toBeVisible();
    await page.locator(".sh-back").click();
    await page.getByTestId("people-face").filter({ hasText: "서지안" }).click();
    await expect(page).toHaveURL(/\/email\/lunch/, { timeout: 20_000 });
  });

  test("in a wide window the day stands beside the open mail", async ({ page }) => {
    await home(page, 1280);
    await expect(page.locator(".ph-letter-subject")).toHaveText("사무실 열쇠 돌려받기");
    await expect(page.locator(".sh-day")).toContainText("가족 저녁");
    await expect(page.getByText(/Queue|QUEUE|시간 날 때/)).toHaveCount(0);
    await nothingCut(page);
    await shot(page, "states-home-1280");
  });

  for (const lang of ["en", "zh"] as const) {
    for (const width of [360, 390, 1280]) {
      test(`nothing is cut at ${width} in ${lang}`, async ({ page }) => {
        await home(page, width, lang, "dark");
        await expect(page.getByTestId("people-face")).toHaveCount(6);
        await nothingCut(page);
        expect(await horizontalOverflow(page)).toBe(0);
        await shot(page, `states-home-${width}-${lang}-dark`);
      });
    }
  }
});

const LANES = /\b(?:PUSH|MEETING|QUEUE|INFO|SILENT|Push|Queue|Silent)\b|레인|지금 확인|시간 날 때/;

test.describe("Moving on a phone", () => {
  test.use({ hasTouch: true });
  for (const lang of ["ko", "en", "zh"] as const) {
    test(`the menu of an open mail offers the four, each to the finger, in ${lang}`, async ({
      page,
    }) => {
      await open(page, { lang, path: "/email/lunch?state=mine", ready: "state-card" });
      await page.getByTestId("state-card").locator("button[aria-haspopup]").first().click();
      const items = page.getByRole("menuitemradio");
      await expect(items).toHaveCount(4);
      for (const item of await items.all()) {
        const box = await item.boundingBox();
        expect(box?.height).toBeGreaterThanOrEqual(44);
        expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
      }
      await expect(page.getByText(LANES)).toHaveCount(0);
      await shot(page, `states-move-menu-390-${lang}`);
      await items.nth(1).click();
      await expect(page.locator(".toast, [role=status]").first()).toBeAttached();
      await shot(page, `states-move-toast-390-${lang}`);
    });
  }
});

test.describe("Search", () => {
  test("is narrowed by a state, with the word on screen", async ({ page }) => {
    const mock = await open(page, { width: 1280, height: 860, path: "/email?q=견적" });
    const asked = () =>
      mock.calls
        .filter((call) => call.path === "/api/email")
        .map((call) => new URLSearchParams(call.search).get("q"));
    await page.getByRole("button", { name: "상태" }).click();
    await expect(page.getByRole("menuitemradio")).toHaveText([
      "전체",
      "내 일",
      "기다림",
      "보기만",
      "끝",
    ]);
    await shot(page, "states-search-menu-1280");
    await page.getByRole("menuitemradio", { name: "내 일" }).click();
    await expect(page.getByRole("combobox")).toHaveValue('견적 state:"내 일"');
    await expect.poll(() => asked().at(-1)).toBe('견적 state:"내 일"');
    await expect(page.getByText(LANES)).toHaveCount(0);
  });
});

const INBOX = {
  id: "primary",
  kind: "primary",
  email: "me@example.com",
  label: null,
  provider: "GOOGLE",
  color: null,
  needsReconnect: false,
  health: { status: "ok" },
};

test.describe("The first run", () => {
  for (const width of [390, 1280]) {
    test(`shows the four states at every step, at ${width}px`, async ({ page }) => {
      const mock = await open(page, {
        width,
        path: "/onboarding",
        user: { onboardingV2: true },
        ready: "onboarding-connect",
        handler: (call) => {
          if (call.path === "/api/providers/available") {
            return { body: { providers: [{ provider: "GOOGLE", kind: "oauth" }] } };
          }
          if (call.path === "/api/email/inboxes") {
            return { body: { inboxes: [INBOX], companyDomains: [], priorities: null } };
          }
          return undefined;
        },
      });
      const next = () => page.getByRole("button", { name: /계속/ }).first().click();
      const clean = () => expect(page.getByText(LANES)).toHaveCount(0);
      await clean();
      await next();
      await expect(page.getByText("내가 답하거나 처리할 일이에요.")).toBeVisible();
      await clean();
      await shot(page, `states-first-name-${width}`);
      await next();
      await expect(page.locator("#onboarding-sync-title")).toBeVisible();
      await clean();
      await shot(page, `states-first-sync-${width}`);
      await next();
      await expect(page.locator("#onboarding-review-title")).toBeVisible();
      await expect(page.getByText("수량을 정해서 답하면 돼요")).toBeVisible();
      await clean();
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `states-first-review-${width}`);
      expect(mock.calls.some((call) => call.path.includes("firewall"))).toBe(false);
    });
  }
});

test.describe("The try without an account", () => {
  for (const [width, lang, name] of [
    [390, "ko", "내 일"],
    [1280, "ko", "내 일"],
    [390, "en", "For you"],
    [390, "zh", "需要我处理"],
  ] as const) {
    test(`answers by a state at ${width}px in ${lang}`, async ({ page }) => {
      const sent: unknown[] = [];
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(
        (value) => localStorage.setItem("klorn-profile", value),
        JSON.stringify({ language: lang }),
      );
      await page.route("**/api/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/auth/providers") return route.fulfill({ json: { fourStates: true } });
        if (path === "/api/playground/classify") {
          return route.fulfill({
            json: {
              engine: "states",
              state: "mine",
              why: { ko: "수량을 정해서 답하면 돼요", en: "Pick a quantity", zh: "请选定数量" }[
                lang
              ],
              rings: false,
              model: "claude-haiku-5-5",
            },
          });
        }
        if (path === "/api/playground/feedback") {
          sent.push(route.request().postDataJSON());
          return route.fulfill({ json: { ok: true } });
        }
        return route.fulfill({ status: 401, json: { error: "signed out" } });
      });
      await openPlayground(page);
      await expect(page.getByText(name).first()).toBeVisible();
      await expect(page.getByText(LANES)).toHaveCount(0);
      await shot(page, `states-try-${width}-${lang}-before`);
      await page
        .getByRole("button", { name: /^(?:이 메일 분류|Sort this email|分类这封邮件)/ })
        .first()
        .click();
      await expect(page.getByRole("heading", { name })).toBeFocused();
      await expect(page.getByText(LANES)).toHaveCount(0);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `states-try-${width}-${lang}`);
      const others = page.getByRole("button", { name: /^(?:기다림|Waiting|等待中)$/ });
      await others.click();
      await expect.poll(() => sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ predictedState: "mine", correctState: "waiting" });
    });
  }
});
