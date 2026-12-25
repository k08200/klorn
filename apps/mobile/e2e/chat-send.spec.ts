/** A mail prepared in the chat is sent from its own card (VITE_CHAT_SEND, on in mock mode). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

const decisions = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __klornHubMock: { decisionLog: Array<[string, string]> } })
        .__klornHubMock.decisionLog,
  );

async function prepare(page: Page) {
  await openApp(page, "/assistant/chat");
  await settle(page);
  await page.getByLabel("메시지").fill("지훈 님에게 메일 써 줘");
  await page.getByRole("button", { name: "보내기", exact: true }).click();
  const card = page.getByRole("region", { name: "메일 보내기" });
  await expect(card.getByText("받는 사람: jihoon@studio.example")).toBeVisible();
  await expect(card.getByText("내일 회의를 오후 3시로 옮겨도 될까요?")).toBeVisible();
  return card;
}

async function confirm(page: Page) {
  await page.getByRole("button", { name: "보내기: 내일 회의 시간" }).click();
  const sheet = page.getByRole("dialog", { name: "이 메일을 보낼까요?" });
  await expect(sheet.getByText("jihoon@studio.example")).toBeVisible();
  await sheet.getByRole("button", { name: "보내기" }).click();
}

test("a send from the chat asks first, then waits ten seconds", async ({ page }) => {
  const card = await prepare(page);
  await confirm(page);
  await expect(card.getByText(/초 후 보내요/)).toBeVisible();
  expect(await decisions(page)).toEqual([]);
  await page.clock.fastForward(11_000);
  await expect(card.getByText("보냈어요. 영수증은 활동에 있어요.")).toBeVisible();
  await expect(card.getByRole("button")).toHaveCount(0);
  expect(await decisions(page)).toEqual([["pa-chat-1", "approve"]]);
});

test("cancelling inside the ten seconds sends nothing", async ({ page }) => {
  const card = await prepare(page);
  await confirm(page);
  await card.getByRole("button", { name: "취소" }).click();
  await page.clock.fastForward(11_000);
  await expect(card.getByRole("button", { name: /^보내기/ })).toBeVisible();
  expect(await decisions(page)).toEqual([]);
});

test("rejecting says nothing was sent", async ({ page }) => {
  const card = await prepare(page);
  await card.getByRole("button", { name: "거절" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "거절하기" }).click();
  await expect(card.getByText("거절했어요. 보내지 않았어요.")).toBeVisible();
  expect(await decisions(page)).toEqual([["pa-chat-1", "reject"]]);
});

test("editing opens the same proposal on Approvals", async ({ page }) => {
  const card = await prepare(page);
  await card.getByRole("button", { name: "승인에서 수정" }).click();
  await expect(page).toHaveURL(/\/assistant\/approvals\/pa-chat-1/);
  await expect(page.getByRole("heading", { name: "내일 회의 시간" })).toBeVisible();
});
