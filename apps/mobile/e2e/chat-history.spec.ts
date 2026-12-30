/** Earlier conversations (VITE_CHAT_HISTORY, on in mock mode): open, search, page, write on. */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function openHistory(page: Page) {
  await page.getByRole("button", { name: "지난 대화", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "지난 대화" });
  await expect(sheet.getByRole("button", { name: /10월 영수증/ })).toBeVisible();
  return sheet;
}

test("an earlier chat opens, a turn goes to it, and the current one is marked", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/assistant/chat");
  await settle(page);
  const sheet = await openHistory(page);
  await expect(sheet.getByRole("button", { name: /디자인팀/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(sheet.getByRole("searchbox")).not.toBeFocused();
  await expect(sheet.getByRole("button", { name: /제목 없는 대화/ })).toBeVisible();
  await sheet.getByRole("button", { name: /10월 영수증/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText("이번 달 영수증 메일은 4통이에요.")).toBeVisible();
  await expect(page.getByText(/민준·하은·도윤 님의 캘린더/)).toHaveCount(0);

  await page.getByLabel("메시지").fill("그중 가장 큰 금액은?");
  await page.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page.locator(".chat-bubble")).toHaveCount(2);
  const written = () =>
    page.evaluate(() => [
      ...(
        window as unknown as { __klornHubMock: { messages: Map<string, unknown[]> } }
      ).__klornHubMock.messages.keys(),
    ]);
  await expect.poll(written).toEqual(["conv-receipts"]);
});

test("search asks the server, and older pages load on request", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openApp(page, "/assistant/chat");
  await settle(page);
  const sheet = await openHistory(page);
  await expect(sheet.getByRole("button", { name: /지난 질문 21/ })).toHaveCount(0);
  await sheet.getByRole("button", { name: "더 보기" }).click();
  await expect(sheet.getByRole("button", { name: /지난 질문 21/ })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "더 보기" })).toHaveCount(0);
  await sheet.getByRole("searchbox").fill("영수증");
  await page.clock.runFor(400);
  await expect(sheet.locator(".chat-history__row")).toHaveCount(1);
  await sheet.getByRole("searchbox").fill("없는 말");
  await page.clock.runFor(400);
  await expect(sheet.getByText("맞는 대화가 없어요.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("a question still being answered does not follow into another chat", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/assistant/chat");
  await settle(page);
  await page.evaluate(() => {
    const w = window as unknown as { __klornHoldChat: Promise<void>; __release: () => void };
    w.__klornHoldChat = new Promise((done) => {
      w.__release = done;
    });
  });
  await page.getByLabel("메시지").fill("오늘 급한 메일 있어?");
  await page.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page.locator(".chat-bubble--pending")).toBeVisible();
  const sheet = await openHistory(page);
  await sheet.getByRole("button", { name: /10월 영수증/ }).click();
  await expect(page.getByText("이번 달 영수증 메일은 4통이에요.")).toBeVisible();
  // Still in flight (no second question yet), and not shown here.
  await expect(page.locator(".chat-composer__chip").first()).toBeDisabled();
  await expect(page.locator(".chat-bubble--pending")).toHaveCount(0);
  // Back in its own chat it is still waiting, and then answered.
  await page.getByRole("button", { name: "지난 대화", exact: true }).click();
  await sheet.getByRole("button", { name: /디자인팀/ }).click();
  await expect(page.locator(".chat-bubble--pending")).toBeVisible();
  await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
  await expect(page.locator(".chat-bubble--pending")).toHaveCount(0);
  await expect(page.locator(".chat-bubble", { hasText: "오늘 급한 메일 있어?" })).toBeVisible();
});

test("on a wide window the side sheet opens the same list", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page, "/mail");
  await settle(page);
  await page
    .getByRole("button", { name: /비서에게/ })
    .first()
    .click();
  const side = page.getByRole("dialog", { name: "비서" });
  await side.getByRole("button", { name: "지난 대화", exact: true }).click();
  await page
    .getByRole("dialog", { name: "지난 대화" })
    .getByRole("button", { name: /10월 영수증/ })
    .click();
  await expect(side.getByText("이번 달 영수증 메일은 4통이에요.")).toBeVisible();
});
