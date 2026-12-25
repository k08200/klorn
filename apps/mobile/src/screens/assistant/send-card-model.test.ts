import { describe, expect, it } from "vitest";
import type { PendingActionWire } from "../../api/wire";
import { pendingActionIdsOf, sendCards, sendPhase } from "./send-card-model";

const action = (over: Partial<PendingActionWire>): PendingActionWire => ({
  id: "a",
  conversationId: "c",
  conversationTitle: null,
  status: "PENDING",
  toolName: "send_email",
  toolArgs: { to: "x@y.example", subject: "S", body: "B" },
  targetLabel: null,
  reasoning: null,
  result: null,
  createdAt: "2026-10-16T01:00:00.000Z",
  ...over,
});

describe("sendPhase", () => {
  it("is sent only when the server says how it ended, and it was not refused", () => {
    expect(sendPhase("PENDING", null)).toBe("pending");
    expect(sendPhase("REJECTED", "User rejected without reason")).toBe("rejected");
    expect(sendPhase("EXECUTED", null)).toBe("sending");
    expect(sendPhase("EXECUTED", '{"success":true,"messageId":"m"}')).toBe("sent");
    expect(sendPhase("EXECUTED", '{"error":"Gmail not connected"}')).toBe("failed");
    expect(sendPhase("EXECUTED", '{"unsupported":true}')).toBe("failed");
    expect(sendPhase("FAILED", "x")).toBe("failed");
  });
});

describe("sendCards", () => {
  it("follows the message's order and skips other tools and unknown ids", () => {
    const rows = [
      action({ id: "a" }),
      action({ id: "b" }),
      action({ id: "c", toolName: "create_event" }),
    ];
    expect(sendCards(["b", "gone", "c", "a"], rows).map((c) => c.model.id)).toEqual(["b", "a"]);
  });

  it("reads the ids defensively", () => {
    expect(pendingActionIdsOf(null)).toEqual([]);
    expect(pendingActionIdsOf({ pendingActionIds: "a" })).toEqual([]);
    expect(pendingActionIdsOf({ pendingActionIds: ["a", 3, ""] })).toEqual(["a"]);
  });
});
