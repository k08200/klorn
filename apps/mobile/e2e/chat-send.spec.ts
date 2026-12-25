/** A mail prepared in the chat is sent from its own card (VITE_CHAT_SEND, on in mock mode). */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

const decisions = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __klornHubMock: { decisionLog: Array<[string, string]> } })
        .__klornHubMock.decisionLog,
  );

interface MockState {
  approveFault: "lost" | "gateway" | "unsure" | "held" | null;
  approvalsDown: boolean;
  conversations: Array<Record<string, unknown>> | null;
  chatSends: Array<{ outcome?: string; status: string; toolArgs: Record<string, string> }>;
}

/** Changes what the mock server holds, as another device or the worker would. */
const onServer = (page: Page, change: (state: MockState) => void) =>
  page.evaluate(`(${change.toString()})(window.__klornHubMock)`);

const UNKNOWN = "이 메일을 보냈는지 알 수 없어요. 다시 보내기 전에 보낸편지함을 확인해 주세요.";

/** Reads the card again, as coming back to the chat does. */
async function reopen(page: Page) {
  await page.getByRole("tab", { name: /^승인/ }).click();
  await page.getByRole("tab", { name: "대화", exact: true }).click();
}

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

for (const [outcome, text] of [
  ["EDITED_SENT", "직접 고쳐서 보낸 메일이에요."],
  ["EXPIRED", "시간이 지나 만료됐어요. 보내지 않았어요."],
  ["SUPERSEDED", "새 초안으로 바뀌었어요. 이 초안은 보내지 않았어요."],
] as const) {
  test(`a draft that ended as ${outcome} says so and offers nothing`, async ({ page }) => {
    const card = await prepare(page);
    await page.evaluate((end) => {
      const mock = (window as unknown as { __klornHubMock: MockState }).__klornHubMock;
      Object.assign(mock.chatSends[0] ?? {}, { status: "REJECTED", outcome: end });
    }, outcome);
    await reopen(page);
    await expect(card.getByText(text)).toBeVisible();
    await expect(card.getByRole("button")).toHaveCount(0);
  });
}

for (const fault of ["lost", "gateway", "unsure"] as const) {
  test(`an approval that ends ${fault} never says it was not sent`, async ({ page }) => {
    const card = await prepare(page);
    await page.evaluate((f) => {
      (window as unknown as { __klornHubMock: MockState }).__klornHubMock.approveFault = f;
    }, fault);
    await confirm(page);
    await page.clock.fastForward(11_000);
    await expect(page.locator(".snackbar--error").getByText(UNKNOWN)).toBeVisible();
    // Read again, the server knows: sent, or still unknown.
    await expect(
      card.getByText(fault === "unsure" ? UNKNOWN : "보냈어요. 영수증은 활동에 있어요."),
    ).toBeVisible();
    await expect(card.getByRole("button")).toHaveCount(0);
  });
}

test("a send the server holds is on its way until it is done", async ({ page }) => {
  const card = await prepare(page);
  await onServer(page, (mock) => {
    mock.approveFault = "held";
  });
  await confirm(page);
  await page.clock.fastForward(11_000);
  await expect(card.getByText("보내는 중이에요.")).toBeVisible();
  // Shown during the request too: go on only once the server has answered it.
  await expect.poll(() => decisions(page)).toEqual([["pa-chat-1", "approve"]]);
  await settle(page);
  await onServer(page, (mock) => {
    Object.assign(mock.chatSends[0] ?? {}, { outcome: "DONE" });
  });
  await page.clock.fastForward(3_500);
  await expect(card.getByText("보냈어요. 영수증은 활동에 있어요.")).toBeVisible();
});

test("the countdown says that leaving sends, is read out once, and leaving does send", async ({
  page,
}) => {
  const card = await prepare(page);
  await confirm(page);
  await expect(card.getByText("화면을 떠나면 바로 보내요.")).toBeVisible();
  await expect(card.getByText(/초 후 보내요/)).toHaveAttribute("aria-hidden", "true");
  const spoken = card.getByText("취소하지 않으면 10초 뒤에 보내요.");
  await page.clock.fastForward(4_000);
  await expect(spoken).toHaveCount(1);
  expect(await decisions(page)).toEqual([]);
  await page.getByRole("tab", { name: /^승인/ }).click();
  await expect.poll(() => decisions(page)).toEqual([["pa-chat-1", "approve"]]);
});

test("a draft changed on another device is not sent; the new text is shown", async ({ page }) => {
  const card = await prepare(page);
  await confirm(page);
  await onServer(page, (mock) => {
    const send = mock.chatSends[0];
    if (send) send.toolArgs = { ...send.toolArgs, body: "오후 4시는 어떠세요?" };
  });
  await page.clock.fastForward(11_000);
  await expect(page.getByText(/다른 기기에서 초안이 바뀌어 보내지 않았어요/)).toBeVisible();
  await expect(card.getByText("오후 4시는 어떠세요?")).toBeVisible();
  await expect(card.getByRole("button", { name: /^보내기/ })).toBeEnabled();
  expect(await decisions(page)).toEqual([]);
});

test("a reply on Approvals names the account it leaves from", async ({ page }) => {
  await openApp(page, "/assistant/approvals/pa-reply");
  await settle(page);
  await page
    .getByRole("button", { name: /^보내기: / })
    .last()
    .click();
  const sheet = page.getByRole("dialog", { name: "이 메일을 보낼까요?" });
  await expect(sheet.getByText("jisu@hanbit.example")).toBeVisible();
});

test("a newer conversation from elsewhere does not take over, or send, during the countdown", async ({
  page,
}) => {
  const card = await prepare(page);
  // Old enough to be read again.
  await page.clock.fastForward(60_000);
  await confirm(page);
  await onServer(page, (mock) => {
    mock.conversations?.unshift({ id: "conv-elsewhere", title: null });
  });
  // Coming back online reads the conversations again.
  await page.clock.fastForward(1_000);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  await settle(page);
  await expect(card.getByText(/초 후 보내요/)).toBeVisible();
  expect(await decisions(page)).toEqual([]);
});

for (const screen of ["chat", "approvals"] as const) {
  test.describe(`confirming a send from ${screen}`, () => {
    test.use({ viewport: { width: 390, height: 780 } });

    /** The confirm sheet is open; its Send button. */
    async function toConfirm(page: Page) {
      await prepare(page);
      if (screen === "approvals") await page.getByRole("tab", { name: /^승인/ }).click();
      await page.getByRole("button", { name: "보내기: 내일 회의 시간" }).click();
      return page
        .getByRole("dialog", { name: "이 메일을 보낼까요?" })
        .getByRole("button", { name: "보내기", exact: true });
    }
    const countdown = (page: Page) => page.getByText(/초 후 보내요/).first();
    const cancel = (page: Page) => page.getByRole("button", { name: "취소", exact: true });

    test("a second tap anywhere on the button does not reach what is beneath", async ({ page }) => {
      const send = await toConfirm(page);
      const box = await send.boundingBox();
      if (!box) throw new Error("no Send button");
      const y = box.y + box.height / 2;
      const spots = [0.1, 0.3, 0.5, 0.7, 0.9].map((part) => box.x + box.width * part);
      await page.mouse.click(spots[2] ?? 0, y);
      await expect(countdown(page)).toBeVisible();
      // The sheet is gone and the finger comes down again, wherever it was.
      const url = page.url();
      for (const x of spots) await page.mouse.click(x, y);
      await expect(countdown(page)).toBeVisible();
      expect(page.url()).toBe(url);
      expect(await decisions(page)).toEqual([]);
      // Half a second later taps work again.
      await cancel(page).click();
      await expect(countdown(page)).toHaveCount(0);
      await page.clock.fastForward(11_000);
      expect(await decisions(page)).toEqual([]);
    });

    test("the keyboard goes on at Cancel, at once", async ({ page }) => {
      const send = await toConfirm(page);
      await send.focus();
      await page.keyboard.press("Enter");
      await expect(cancel(page)).toBeFocused();
      await expect(page.locator("[data-tap-guard]")).toHaveCount(1);
      await page.keyboard.press("Enter");
      await expect(countdown(page)).toHaveCount(0);
      await page.clock.fastForward(11_000);
      expect(await decisions(page)).toEqual([]);
    });
  });
}

test("after a lost answer Approvals never offers the old draft again", async ({ page }) => {
  await prepare(page);
  await page.getByRole("tab", { name: /^승인/ }).click();
  await onServer(page, (mock) => {
    mock.approveFault = "lost";
  });
  await confirm(page);
  await expect(page.getByRole("button", { name: "수정: 내일 회의 시간" })).toHaveCount(0);
  await page.evaluate(() => {
    const seen = window as unknown as { __oldCard?: boolean };
    new MutationObserver(() => {
      if (document.querySelector('[aria-label="수정: 내일 회의 시간"]')) seen.__oldCard = true;
    }).observe(document.body, { subtree: true, childList: true });
  });
  // The list cannot be read again either.
  await onServer(page, (mock) => {
    mock.approvalsDown = true;
  });
  await page.clock.fastForward(11_000);
  await expect(page.locator(".snackbar--error").getByText(UNKNOWN)).toBeVisible();
  await page.clock.fastForward(20_000);
  // Coming back to the screen does not bring it back.
  await page.getByRole("tab", { name: "대화", exact: true }).click();
  await page.getByRole("tab", { name: /^승인/ }).click();
  await settle(page);
  await expect(page.getByRole("button", { name: "수정: 내일 회의 시간" })).toHaveCount(0);
  await onServer(page, (mock) => {
    mock.approvalsDown = false;
  });
  await page.clock.fastForward(60_000);
  await settle(page);
  expect(
    await page.evaluate(() => (window as unknown as { __oldCard?: boolean }).__oldCard),
  ).toBeUndefined();
});
