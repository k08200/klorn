import { expect, type Locator, type Page, test } from "@playwright/test";
import en from "../src/lib/locales/en";
import ko from "../src/lib/locales/ko";
import { lowestContrast } from "./support/contrast";

/**
 * Support replies (SUPPORT_REPLY) on every screen that shows them, in Korean and English, on a
 * desktop and a 390 px phone: the switch in Settings, the card on Approvals with its editor, and
 * the notice in the bell. Nothing is cut off, and what a finger touches is 44 px.
 *
 * Run: pnpm exec playwright test e2e/support-reply-screens.spec.ts
 * SHOT=<folder> also keeps a picture of each.
 */

const TEXTS = {
  ko: {
    words: ko,
    subject: "Re: 보청기 문의 (HB-20714)",
    body: "안녕하세요.\n\nHB-20714 건으로 연락드립니다.\n\n답장 감사합니다. 그런데 제가 여쭤본 아래 내용은 답장에 없는 것 같아 다시 여쭙니다.\n- 3월 2일: “이 모델에 방진 필터를 끼워도 되나요? 끼우면 소리가 작아지는지도 궁금합니다.”\n\n번거로우시겠지만 부탁드립니다. 감사합니다.\n\n문소라 드림",
    point: "같은 금액이 들어온 기록이 있습니다. 이 환불이 맞는지 확인해 주세요.",
    notice: "맑은귀 상담실에서 온 메일에 답장을 써 두었습니다. 이렇게 보낼까요?",
    sent: "맑은귀 상담실에 고맙다고 답했습니다. 이 일은 완료되었습니다.",
    sentTitle: "답했어요 · 끝",
    thanks:
      "안녕하세요.\n\nHB-20714 건 답장 잘 받았습니다. 친절히 알려 주셔서 감사합니다.\n\n문소라 드림",
  },
  en: {
    words: en,
    subject: "Re: Your refund (TA-40718)",
    body: "Hello,\n\nI am writing about TA-40718.\n\nThank you for your answer. I could not find an answer to this question of mine, so I am asking again:\n- 2 March: “Could you tell me on which date I should expect the refund?”\n\nThank you for your help.\n\nAda Quill",
    point: "The same amount has come in. Please see whether it is this refund.",
    notice: "A reply to Tarn Audio Support is written. Shall it go like this?",
    sent: "The AI thanked Tarn Audio Support. This matter is done.",
    sentTitle: "Answered · Done",
    thanks: "Hello,\n\nI received your answer on TA-40718. Thank you for your help.\n\nAda Quill",
  },
} as const;
type Language = keyof typeof TEXTS;

const SIZES = [
  { name: "desktop", viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false },
  { name: "phone", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
];

interface State {
  supportReplies?: boolean;
  points: string[];
  fail: boolean;
  patches: unknown[];
}

async function open(page: Page, language: Language, path: string, over: Partial<State> = {}) {
  const text = TEXTS[language];
  const state: State = {
    supportReplies: true,
    points: [text.point],
    fail: false,
    patches: [],
    ...over,
  };
  await page.addInitScript((lang) => {
    localStorage.setItem("klorn-token", "e2e-test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language: lang }));
  }, language);
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "u1",
          email: "operator@example.com",
          name: "Ada Quill",
          plan: "PRO",
          role: "USER",
          timezone: "Asia/Seoul",
          googleConnected: true,
          googleNeedsReconnect: false,
          hasAnyMailSource: true,
          unifiedHome: true,
          mailV2: true,
          shellV3: true,
          peopleHome: true,
          liquidGlass: true,
        },
      },
    }),
  );
  await page.route("**/api/today/needs-you**", (route) =>
    route.fulfill({
      json: { items: [], needsYouCount: 0, incomplete: [], generatedAt: new Date().toISOString() },
    }),
  );
  await page.route("**/api/autonomy/contacts", (route) =>
    route.fulfill({
      json: {
        grants: [],
        suggestions: [],
        inboxes: [{ inbox: "primary", address: "me@mine.example", status: "ready" }],
        autoSend: "on",
      },
    }),
  );
  await page.route("**/api/automations", (route) => {
    if (route.request().method() !== "PATCH") {
      const { supportReplies } = state;
      return route.fulfill({
        json: { attentionMode: "AUTO", replyTone: "MATCH_ME", supportReplies },
      });
    }
    const patch = route.request().postDataJSON() as { supportReplies: boolean };
    state.patches.push(patch);
    if (state.fail) return route.fulfill({ status: 500, json: {} });
    state.supportReplies = patch.supportReplies;
    return route.fulfill({ json: patch });
  });
  await page.route("**/api/notifications**", (route) =>
    route.fulfill({
      json: {
        notifications: [
          {
            id: "n1",
            type: "support_reply",
            title: text.sentTitle,
            message: `${text.sent}\n\n${text.thanks}`,
            link: "/email/e-1",
            isRead: false,
            createdAt: new Date().toISOString(),
          },
        ],
        count: 1,
        unread: 1,
      },
    }),
  );
  await page.route("**/api/chat/pending-actions**", (route) =>
    route.fulfill({
      json: {
        actions: [
          {
            id: "a1",
            conversationId: "c1",
            conversationTitle: null,
            status: "PENDING",
            toolName: "send_email",
            toolArgs: { to: "help@tarn.example", subject: text.subject, body: text.body },
            targetLabel: null,
            reasoning: [text.notice, ...state.points].join(" "),
            result: null,
            createdAt: new Date().toISOString(),
            draftVersion: "v1",
            supportReply: { points: state.points },
          },
        ],
      },
    }),
  );
  await page.goto(path);
  return state;
}

/** Inside the page from edge to edge, with none of its own text clipped. */
async function expectWhole(page: Page, part: Locator) {
  const box = await part.boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
  const cut = await part.evaluate((root) =>
    [root, ...root.querySelectorAll("*")]
      .filter((el) => {
        const { overflowX, overflowY } = getComputedStyle(el);
        const clips = overflowX !== "visible" || overflowY !== "visible";
        const field = el.matches("textarea, input, .sr-only");
        return (
          clips &&
          !field &&
          (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
        );
      })
      .map((el) => `${el.tagName}: ${el.textContent?.slice(0, 60)}`),
  );
  expect(cut).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
}

/** A mouse needs less: components/ui/button.tsx makes its buttons this tall only for a finger. */
async function expectTouchable(page: Page, ...targets: Locator[]) {
  if (!(await page.evaluate(() => matchMedia("(pointer: coarse)").matches))) return;
  for (const target of targets) {
    const box = await target.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
  }
}

for (const { name, ...device } of SIZES) {
  for (const language of ["ko", "en"] as const) {
    test.describe(`${name}, ${language}`, () => {
      test.use(device);
      const { words, point, notice, body, sent, thanks } = TEXTS[language];
      const shot = async (page: Page, what: string) => {
        if (!process.env.SHOT) return;
        await page.screenshot({ path: `${process.env.SHOT}/${what}-${name}-${language}.png` });
      };

      test("the switch in Settings is saved, and stays so", async ({ page }) => {
        const state = await open(page, language, "/settings/assistant");
        const toggle = page.getByRole("switch", { name: words["supportReply.setting.title"] });
        await expect(toggle).toBeChecked();
        await expect(toggle).toHaveAccessibleDescription(words["supportReply.setting.desc"]);
        await toggle.scrollIntoViewIfNeeded();
        await expectTouchable(page, toggle);
        const row = toggle.locator("xpath=ancestor::div[contains(@class,'p-5')][1]");
        await expectWhole(page, row);
        expect((await lowestContrast(row)).ratio).toBeGreaterThanOrEqual(4.5);
        await shot(page, "settings");

        await toggle.click();
        await expect(toggle).not.toBeChecked();
        await expect.poll(() => state.patches).toEqual([{ supportReplies: false }]);
        await page.reload();
        await expect(toggle).not.toBeChecked();
      });

      test("the card on Approvals is whole, and so is its editor", async ({ page }) => {
        await open(page, language, "/assistant/approvals");
        const card = page.locator("article").filter({ hasText: point });
        const button = (key: string) => card.getByRole("button", { name: words[key], exact: true });
        const send = button("assistantHub.approvals.approveSend");
        await expect(send).toBeVisible();
        await expect(card.getByText(body.split("\n").at(-1) ?? "", { exact: false })).toBeVisible();
        await expectWhole(page, card);
        await expectTouchable(
          page,
          send,
          button("supportReply.edit"),
          button("supportReply.dismiss"),
        );
        // Reached without scrolling, on a phone right above the tab bar.
        await expect(send).toBeInViewport({ ratio: 1 });
        const tabs = page.getByTestId("bottom-tabs");
        if (await tabs.isVisible()) {
          const [bar, foot] = [await send.boundingBox(), await tabs.boundingBox()];
          expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual(foot?.y ?? 0);
        }
        // The glass and its buttons: api web-liquid-tokens.test.ts.
        for (const part of [card.getByRole("region"), card.locator("dl"), card.getByText(body)]) {
          expect((await lowestContrast(part)).ratio).toBeGreaterThanOrEqual(4.5);
        }
        await shot(page, "approvals");
        await button("supportReply.edit").click();
        const field = card.getByLabel(words["chat.action.send.body"]);
        await expect(field).toBeFocused();
        await expect(field).toHaveValue(body);
        await expect(send).toBeHidden();
        await expectWhole(page, card);
        await expectTouchable(
          page,
          field,
          card.getByLabel(words["chat.action.send.subject"]),
          button("supportReply.save"),
          button("chat.action.cancelEdit"),
        );
        await shot(page, "approvals-edit");
      });

      test("with nothing to look at, the reason is one step away", async ({ page }) => {
        await open(page, language, "/assistant/approvals", { points: [] });
        const card = page.locator("article").filter({ hasText: body.split("\n").at(-1) });
        const why = card.getByText(words["assistantHub.approvals.whyThis"]);
        await expect(card.getByText(notice, { exact: false })).toBeHidden();
        await expectTouchable(page, why);
        await why.click();
        await expect(card.getByText(notice, { exact: false })).toBeVisible();
        await why.scrollIntoViewIfNeeded();
        await expectWhole(page, card);
        await shot(page, "approvals-why");
      });

      test("the bell shows the whole text that went out", async ({ page }) => {
        await open(page, language, "/settings");
        await page.locator('button[aria-haspopup="dialog"]:visible').first().waitFor();
        await page
          .getByRole("button", { name: language === "ko" ? /^알림/ : /^Notifications/ })
          .first()
          .click();
        await page.getByRole("tab", { name: words["shellV3.bell.activity"] }).click();
        const text = page.getByRole("dialog").getByText(sent, { exact: false });
        await expect(text).toBeVisible();
        await expectWhole(page, text);
        await shot(page, "bell");
        // The mail itself is one step away, and none of it stands in the row before.
        const end = page.getByRole("dialog").getByText(thanks.split("\n").at(-1) ?? "", {
          exact: false,
        });
        await expect(end).toBeHidden();
        const more = page.getByText(words["supportReply.sentText"], { exact: true });
        await expectTouchable(page, more);
        await more.click();
        await expect(end).toBeVisible();
        await expect(page).toHaveURL(/\/settings/);
        await shot(page, "bell-text");
      });
    });
  }
}

test("a switch that could not be saved goes back and says so", async ({ page }) => {
  await open(page, "en", "/settings/assistant", { fail: true });
  const toggle = page.getByRole("switch", { name: en["supportReply.setting.title"] });
  await toggle.click();
  await expect(page.getByText(en["supportReply.setting.failed"])).toBeVisible();
  await expect(toggle).toBeChecked();
});

test("there is no row while the feature is closed", async ({ page }) => {
  await open(page, "en", "/settings/assistant", { supportReplies: undefined });
  await expect(page.getByRole("region", { name: en["settings.approvals.title"] })).toBeVisible();
  await expect(page.getByText(en["supportReply.setting.title"])).toHaveCount(0);
});
