/**
 * Telegram confirm buttons for chat clean-up cards (PR6): `mpl:<planId>:y|n`.
 * A press runs only the presser's own TELEGRAM plan, only from the private chat
 * linked to them, and the callback data never carries a mail address.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const confirmChatPlan = vi.hoisted(() => vi.fn());
const cancelChatPlan = vi.hoisted(() => vi.fn());
const sendMessage = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const answerCallback = vi.hoisted(() => vi.fn(async () => ({ ok: true })));

vi.mock("../mail/chat-mail-confirm.js", () => ({ confirmChatPlan, cancelChatPlan }));
vi.mock("../notify/telegram.js", () => ({
  sendTelegramMessage: sendMessage,
  answerTelegramCallback: answerCallback,
}));
vi.mock("../notify/notification-strings.js", () => ({
  getUserNotificationLanguage: vi.fn(async () => "en"),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { __resetDedupForTests } from "../agentcore/agent-dedup.js";
import {
  buildMailPlanCallbackData,
  handleMailPlanCallback,
  MAIL_PLAN_CALLBACK_RE,
  sendTelegramMailCard,
} from "../agentcore/telegram-mail-plan.js";
import type { MailPlanDraft } from "../mail/chat-mail-plan.js";

const PLAN_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

function draft(over: Partial<MailPlanDraft> = {}): MailPlanDraft {
  return {
    type: "plan",
    planId: PLAN_ID,
    idsHash: "f".repeat(64),
    expiresAt: "2026-12-08T10:15:00.000Z",
    kind: "trash",
    count: 12,
    accounts: ["me@example.com"],
    topSenders: [{ address: "news@shop.example", count: 12 }],
    sample: [
      { id: "e1", from: "Shop <news@shop.example>", subject: "Sale!", receivedAt: "2026-12-01" },
    ],
    undoable: true,
    ...over,
  };
}

function press(over: Partial<Parameters<typeof handleMailPlanCallback>[0]> = {}) {
  return {
    callbackId: `cb-${Math.random()}`,
    chatId: "555",
    fromId: "555",
    data: `mpl:${PLAN_ID}:y`,
    userId: "u1",
    ...over,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  __resetDedupForTests();
  confirmChatPlan.mockReset();
  confirmChatPlan.mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      kind: "trash",
      result: { batchId: "b1", status: "DONE", requested: 12, succeeded: 12, failed: [] },
    },
  });
  cancelChatPlan.mockReset();
  cancelChatPlan.mockResolvedValue({ ok: true });
  sendMessage.mockClear();
  answerCallback.mockClear();
});

describe("callback data", () => {
  it("fits Telegram's 64-byte callback limit and carries only the plan id", () => {
    const yes = buildMailPlanCallbackData(PLAN_ID, "y");
    const no = buildMailPlanCallbackData(PLAN_ID, "n");
    expect(yes).toBe(`mpl:${PLAN_ID}:y`);
    expect(no).toBe(`mpl:${PLAN_ID}:n`);
    for (const data of [yes, no]) {
      expect(Buffer.byteLength(data ?? "", "utf8")).toBeLessThanOrEqual(64);
      expect(data).not.toContain("@");
    }
  });

  it("refuses anything that isn't a plan id, so data can't exceed 64 bytes or carry text", () => {
    expect(buildMailPlanCallbackData("x".repeat(70), "y")).toBeNull();
    expect(buildMailPlanCallbackData("news@shop.example", "y")).toBeNull();
    expect(MAIL_PLAN_CALLBACK_RE.test(`mpl:${PLAN_ID}:Y`)).toBe(false);
    expect(MAIL_PLAN_CALLBACK_RE.test(`mpl:${PLAN_ID}:y:extra`)).toBe(false);
  });
});

describe("sendTelegramMailCard", () => {
  it("sends the card as plain text with Confirm and Cancel buttons and no link preview", async () => {
    await sendTelegramMailCard("555", "en", draft());
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [chatId, text, opts] = sendMessage.mock.calls[0] as unknown as [
      string,
      string,
      {
        inlineKeyboard: Array<Array<{ text: string; callback_data: string }>>;
        noLinkPreview: boolean;
      },
    ];
    expect(chatId).toBe("555");
    expect(text).toContain("Move 12 mails to Trash?");
    expect(text).toContain("me@example.com");
    expect(text).toContain("Sale!");
    expect(text).toContain("Recently cleaned");
    expect(opts.noLinkPreview).toBe(true);
    expect(opts.inlineKeyboard[0].map((b) => b.callback_data)).toEqual([
      `mpl:${PLAN_ID}:y`,
      `mpl:${PLAN_ID}:n`,
    ]);
  });

  it("says an unsubscribe can't be undone and lists at most the card's senders", async () => {
    const senders = Array.from({ length: 20 }, (_, i) => ({
      sender: `list${i}@${"x".repeat(300)}.example`,
      account: null,
    }));
    await sendTelegramMailCard(
      "555",
      "en",
      draft({
        kind: "unsubscribe",
        count: 20,
        undoable: false,
        unsubscribe: { senders, needsConfirmation: [], alsoArchive: true },
      }),
    );
    const text = (sendMessage.mock.calls[0] as unknown as [string, string])[1];
    expect(text).toContain("Unsubscribe from 20 senders?");
    expect(text).toContain("can't be undone");
    // 20 long addresses still fit one Telegram message.
    expect(text.length).toBeLessThan(4096);
  });

  it("does not let a mail subject expand into another placeholder", async () => {
    await sendTelegramMailCard(
      "555",
      "en",
      draft({ sample: [{ id: "e1", from: "a", subject: "{count} {list}", receivedAt: "x" }] }),
    );
    const text = (sendMessage.mock.calls[0] as unknown as [string, string])[1];
    expect(text).toContain("• {count} {list}");
  });

  it("defangs links in mail subjects so the card can't carry a clickable link", async () => {
    await sendTelegramMailCard(
      "555",
      "en",
      draft({
        sample: [
          { id: "e1", from: "a", subject: "Verify at https://evil.example/login", receivedAt: "x" },
        ],
      }),
    );
    const text = (sendMessage.mock.calls[0] as unknown as [string, string])[1];
    expect(text).not.toContain("https://");
    expect(text).not.toContain("evil.example");
    expect(text).toContain("evil[.]example");
  });

  it("points an undo card to Recently cleaned without buttons", async () => {
    await sendTelegramMailCard("555", "ko", {
      type: "undo",
      batchId: "b1",
      action: "trash",
      count: 3,
      createdAt: "2026-12-08T10:00:00.000Z",
      undoExpiresAt: "2026-12-15T10:00:00.000Z",
    });
    const [, text, opts] = sendMessage.mock.calls[0] as unknown as [
      string,
      string,
      { inlineKeyboard?: unknown },
    ];
    expect(text).toContain("최근 정리");
    expect(opts?.inlineKeyboard).toBeUndefined();
  });
});

describe("handleMailPlanCallback", () => {
  it("confirms the presser's own TELEGRAM plan with its pinned hash and reports the outcome", async () => {
    await handleMailPlanCallback(press());
    await flush();
    expect(confirmChatPlan).toHaveBeenCalledWith("u1", PLAN_ID, {
      source: "TELEGRAM",
      idsHash: null,
    });
    expect(answerCallback).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith("555", "12 moved to Trash.", {
      noLinkPreview: true,
    });
  });

  it("refuses a press from someone other than the linked private chat's user", async () => {
    // A group chat: the chat id is the group's, the presser is someone else.
    await handleMailPlanCallback(press({ chatId: "-100200", fromId: "777" }));
    await handleMailPlanCallback(press({ fromId: null }));
    expect(confirmChatPlan).not.toHaveBeenCalled();
    expect(cancelChatPlan).not.toHaveBeenCalled();
    expect(answerCallback).toHaveBeenCalledWith(expect.any(String), "Unsupported action.");
  });

  it("refuses malformed data without touching any plan", async () => {
    for (const data of [`mpl:${PLAN_ID}:x`, "mpl:not-a-uuid:y", `mpl:${PLAN_ID}`]) {
      await handleMailPlanCallback(press({ data }));
    }
    expect(confirmChatPlan).not.toHaveBeenCalled();
    expect(answerCallback).toHaveBeenCalledTimes(3);
  });

  it("tells the presser when the plan isn't theirs (another owner's plan is not found)", async () => {
    confirmChatPlan.mockResolvedValue({
      ok: false,
      status: 404,
      code: "NOT_FOUND",
      error: "Not found.",
    });
    await handleMailPlanCallback(press({ userId: "someone-else" }));
    await flush();
    expect(confirmChatPlan).toHaveBeenCalledWith("someone-else", PLAN_ID, expect.anything());
    expect(sendMessage).toHaveBeenCalledWith(
      "555",
      "This card isn't available any more.",
      expect.anything(),
    );
  });

  it("says when a block's existing mail didn't move", async () => {
    confirmChatPlan.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        kind: "block",
        block: { value: "news@shop.example" },
        existing: { status: "ERROR" },
      },
    });
    await handleMailPlanCallback(press());
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(
      "555",
      "Blocked news@shop.example. Their existing mail wasn't moved.",
      expect.anything(),
    );
  });

  it("never offers a clean retry after an unsubscribe failed part-way", async () => {
    confirmChatPlan.mockResolvedValue({
      ok: false,
      status: 500,
      code: "UNSUBSCRIBE_FAILED",
      error: "x",
    });
    await handleMailPlanCallback(press());
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(
      "555",
      "Some unsubscribe requests may have gone out. Check Klorn → Subscriptions.",
      expect.anything(),
    );
  });

  it("runs a redelivered press once", async () => {
    const one = press();
    await handleMailPlanCallback(one);
    await handleMailPlanCallback(one);
    await flush();
    expect(confirmChatPlan).toHaveBeenCalledTimes(1);
  });

  it("cancels on n without running anything", async () => {
    await handleMailPlanCallback(press({ data: `mpl:${PLAN_ID}:n` }));
    expect(cancelChatPlan).toHaveBeenCalledWith("u1", PLAN_ID, "TELEGRAM");
    expect(confirmChatPlan).not.toHaveBeenCalled();
    expect(answerCallback).toHaveBeenCalledWith(expect.any(String), "Cancelled. Nothing changed.");
  });

  it("never throws when the confirm fails (fire-and-forget)", async () => {
    confirmChatPlan.mockRejectedValue(new Error("db down"));
    await expect(handleMailPlanCallback(press())).resolves.toBeUndefined();
    await flush();
    // Part of it may have run: never "nothing changed" here.
    expect(sendMessage).toHaveBeenCalledWith(
      "555",
      "Something went wrong. Check Klorn → Recently cleaned before trying again.",
      expect.anything(),
    );
  });
});
