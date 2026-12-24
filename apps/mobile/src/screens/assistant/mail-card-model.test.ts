import { describe, expect, it } from "vitest";
import {
  cardExpired,
  confirmOutcome,
  readMailCard,
  refusalOf,
  titleOf,
  undoNoteOf,
  undoOutcome,
} from "./mail-card-model";

const NOW = Date.parse("2026-10-16T10:28:00+09:00");
const ID = "11111111-1111-4111-8111-111111111111";

function plan(over: Record<string, unknown> = {}) {
  return {
    type: "plan",
    planId: ID,
    idsHash: "a".repeat(64),
    expiresAt: new Date(NOW + 60_000).toISOString(),
    kind: "trash",
    count: 12,
    accounts: ["me@x.example"],
    topSenders: [{ address: "news@x.example", count: 9 }],
    sample: [{ id: "s", from: "news@x.example", subject: "Sale" }],
    undoable: true,
    ...over,
  };
}

describe("reading a card", () => {
  it("reads a plan and an undo", () => {
    expect(readMailCard(plan())).toMatchObject({ type: "plan", kind: "trash", count: 12 });
    const undo = {
      type: "undo",
      batchId: ID,
      action: "spam",
      count: 2,
      undoExpiresAt: "2026-11-01",
    };
    expect(readMailCard(undo)).toMatchObject({ type: "undo", action: "spam" });
  });

  it("shows no card for a shape it does not know", () => {
    for (const value of [
      null,
      "plan",
      { type: "other" },
      plan({ kind: "delete_forever" }),
      plan({ planId: "../../x" }),
      plan({ idsHash: "short" }),
      plan({ count: "12" }),
    ]) {
      expect(readMailCard(value)).toBeNull();
    }
  });

  it("never offers a block or an unsubscribe that does not say who it is about", () => {
    expect(readMailCard(plan({ kind: "block" }))).toBeNull();
    expect(readMailCard(plan({ kind: "block", block: { value: "", mode: "SPAM" } }))).toBeNull();
    expect(readMailCard(plan({ kind: "unsubscribe", unsubscribe: { senders: [] } }))).toBeNull();
    const card = readMailCard(
      plan({ kind: "block", block: { value: "a@x.example", mode: "SPAM" } }),
    );
    if (card?.type !== "plan") throw new Error("no card");
    expect(titleOf(card)).toEqual({
      key: "assistant.mailCard.title.block",
      params: { value: "a@x.example" },
    });
  });

  it("expires at its time, and when the time cannot be read", () => {
    const card = readMailCard(plan());
    if (!card) throw new Error("no card");
    expect(cardExpired(card, NOW)).toBe(false);
    expect(cardExpired(card, NOW + 60_000)).toBe(true);
    expect(cardExpired({ ...card, expiresAt: "soon" } as typeof card, NOW)).toBe(true);
  });
});

describe("what the card says afterwards", () => {
  const mail = (status: string, succeeded: number, failed = 0) =>
    confirmOutcome({
      kind: "trash",
      result: { status, succeeded, failed: Array.from({ length: failed }) },
    });

  it("reports what moved, and never calls a failure a success", () => {
    expect(mail("DONE", 12)).toEqual({
      problem: false,
      lines: [{ plural: "assistant.mailCard.done.trash", count: 12 }],
    });
    expect(mail("PARTIAL", 10, 2)).toEqual({
      problem: true,
      lines: [
        { plural: "assistant.mailCard.done.trash", count: 10 },
        { plural: "assistant.mailCard.done.failed", count: 2 },
      ],
    });
    expect(mail("FAILED", 0, 12)).toMatchObject({ problem: true });
    expect(mail("RUNNING", 0)).toEqual({
      problem: false,
      lines: [{ key: "assistant.mailCard.done.running" }],
    });
  });

  it("covers a block, an unsubscribe and an undo that worked only in part", () => {
    const block = { value: "a@x.example" };
    expect(confirmOutcome({ kind: "block", block, existing: { status: "BUSY" } }).problem).toBe(
      true,
    );
    expect(confirmOutcome({ kind: "block", block, existing: null }).problem).toBe(false);
    const items = [{ status: "done" }, { status: "failed" }];
    expect(confirmOutcome({ kind: "unsubscribe", result: { items } })).toEqual({
      problem: true,
      lines: [{ key: "assistant.mailCard.done.unsubscribe", params: { count: 1, total: 2 } }],
    });
    expect(undoOutcome({ restored: 3, failed: [{}] }).problem).toBe(true);
    expect(undoOutcome({ status: "UNDOING" }).problem).toBe(false);
  });

  it("lets the user retry only what a retry can fix", () => {
    expect(refusalOf("PLAN_USED").final).toBe(true);
    // Only the server knows an expired plan never ran.
    expect(refusalOf("PLAN_EXPIRED").key).toBe("assistant.mailCard.error.expired");
    expect(refusalOf("BATCH_RUNNING").final).toBe(false);
    expect(refusalOf(null)).toEqual({ key: "assistant.mailCard.error.unknown", final: false });
    expect(refusalOf(null, "cancel").key).toBe("assistant.mailCard.error.cancel");
  });

  it("says how to take it back, and that an unsubscribe cannot be", () => {
    expect(undoNoteOf("trash")).toBe("assistant.mailCard.undoNote");
    expect(undoNoteOf("block")).toBe("assistant.mailCard.undoBlock");
    expect(undoNoteOf("unsubscribe")).toBe("assistant.mailCard.noUndo");
  });
});
