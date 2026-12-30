import type { InboxOption } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import type { PendingActionWire } from "../../api/wire";
import { approvalModel } from "./model";
import {
  approveProblem,
  pendingActionIdsOf,
  sendCards,
  senderAddress,
  sendPhase,
} from "./send-card-model";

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
  it("follows the server's outcome, whatever the status says", () => {
    const end = (outcome: string) => sendPhase({ status: "REJECTED", result: null, outcome });
    expect(
      ["EDITED_SENT", "EXPIRED", "SUPERSEDED", "CANCELLED", "REJECTED", "UNKNOWN"].map(end),
    ).toEqual(["editedSent", "expired", "replaced", "cancelled", "rejected", "unknown"]);
    expect(sendPhase({ status: "EXECUTED", result: null, outcome: "RUNNING" })).toBe("sending");
  });

  it("says failed only for the provider's refusal of a send that ran", () => {
    const failed = (status: string) => sendPhase({ status, result: "x", outcome: "FAILED" });
    expect(failed("EXECUTED")).toBe("failed");
    expect(failed("FAILED")).toBe("unknown");
  });

  it("claims no more than the status proves on an older server", () => {
    const old = (status: string, result: string | null) => sendPhase({ status, result });
    expect(old("PENDING", null)).toBe("pending");
    expect(old("REJECTED", "User rejected without reason")).toBe("closed");
    expect(old("FAILED", "x")).toBe("unknown");
    expect(old("EXECUTED", null)).toBe("sending");
    expect(old("EXECUTED", '{"success":true,"messageId":"m"}')).toBe("sent");
    expect(old("EXECUTED", '{"error":"Gmail not connected"}')).toBe("failed");
    expect(old("EXECUTED", '{"unsupported":true}')).toBe("failed");
  });
});

describe("approveProblem", () => {
  const http = (status: number, code: string | null = null) =>
    approveProblem(new ApiError("http", status, "", null, code), true);

  it("is unknown whenever the mail may have gone out", () => {
    expect(approveProblem(new ApiError("network", 0, "", null), true)).toBe("unknown");
    expect(approveProblem(new ApiError("timeout", 0, "", null), true)).toBe("unknown");
    expect(approveProblem(new ApiError("parse", 200, "", null), true)).toBe("unknown");
    expect(approveProblem(new TypeError("x"), true)).toBe("unknown");
    expect([500, 502, 504, 408].map((s) => http(s))).toEqual(Array(4).fill("unknown"));
    expect(http(500, "SEND_OUTCOME_UNKNOWN")).toBe("unknown");
    expect(http(400, "ACTION_ALREADY_DECIDED")).toBe("unknown");
    expect(http(409, "ACTION_ALREADY_DECIDED")).toBe("unknown");
  });

  it("is a failure only when the server says nothing ran", () => {
    const failed = new ApiError("http", 500, "", null, "ACTION_FAILED");
    expect(approveProblem(failed, false)).toBe("failed");
    expect(approveProblem(failed, true)).toBe("unknown");
    expect([401, 403, 404, 410, 429].map((s) => http(s))).toEqual(Array(5).fill("failed"));
    expect(http(409, "DRAFT_CHANGED")).toBe("changed");
  });
});

describe("senderAddress", () => {
  const box = (id: string | null, email: string): InboxOption => ({
    id,
    email,
    kind: id ? "linked" : "primary",
    needsReconnect: false,
    provider: "GOOGLE",
    purpose: null,
  });
  const inboxes = [box(null, "me@home.example"), box("w", "me@work.example")];
  const reply = { to: "x@y.example", body: "B", in_reply_to_email_id: "e" };
  const from = (over: Partial<PendingActionWire>) =>
    senderAddress(approvalModel(action(over)), inboxes);

  it("names the account the server says, and guesses nothing", () => {
    expect(from({ fromInbox: "primary" })).toBe("me@home.example");
    expect(from({ fromInbox: "w", toolArgs: reply })).toBe("me@work.example");
    expect(from({ fromInbox: "gone", toolArgs: reply })).toBeNull();
    expect(from({ toolArgs: reply })).toBeNull();
    expect(from({})).toBe("me@home.example");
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
