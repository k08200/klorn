/**
 * The user's to-do behind "I'll get back to you" in an unattended reply
 * (epic #1844, appointment rule 11). Klorn said it on the user's behalf, so the
 * row is the user's to act on (owner USER) and Klorn's words (madeBy KLORN).
 * One per answered mail; dismissed only when the reply certainly did not leave.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  upsertCommitment: vi.fn(async () => ({ id: "todo-1" })),
  updateCommitment: vi.fn(async () => ({ id: "todo-1" })),
  captureDbFailure: vi.fn(),
}));

vi.mock("../report-db-failure.js", () => ({
  captureDbFailure: m.captureDbFailure,
  logDbFailure: vi.fn(),
}));

vi.mock("../pim/commitments.js", () => ({
  upsertCommitment: m.upsertCommitment,
  updateCommitment: m.updateCommitment,
}));

import {
  dismissFollowUpTodo,
  followUpDedupKey,
  saveFollowUpTodo,
  settleFollowUpAfterFailedSend,
} from "../agentcore/auto-reply-follow-up.js";

beforeEach(() => vi.clearAllMocks());

describe("saveFollowUpTodo", () => {
  it("records the user's to-do: Klorn's words, the user's to act on, confirmed, no due date", async () => {
    const saved = await saveFollowUpTodo("u-1", {
      emailId: "row-1",
      gmailId: "g-1",
      threadId: "t-1",
      subject: "Book recommendation?",
      toAddr: "minsu@example.com",
    });

    expect(saved).toEqual({ id: "todo-1" });
    expect(m.upsertCommitment).toHaveBeenCalledWith("u-1", {
      title: "Reply to minsu@example.com",
      description: "Book recommendation?",
      kind: "FOLLOW_UP",
      owner: "USER",
      madeBy: "KLORN",
      counterpartyEmail: "minsu@example.com",
      dueAt: null,
      sourceType: "EMAIL",
      sourceId: "row-1",
      threadId: "t-1",
      confidence: 1,
      dedupKey: "auto-reply-follow-up:g-1",
    });
  });

  it("keeps one to-do per answered mail", () => {
    expect(followUpDedupKey("g-1")).toBe("auto-reply-follow-up:g-1");
  });

  it("keeps a long subject short", async () => {
    await saveFollowUpTodo("u-1", {
      emailId: "row-1",
      gmailId: "g-1",
      threadId: null,
      subject: "x".repeat(500),
      toAddr: "a@example.com",
    });

    const input = (m.upsertCommitment.mock.calls[0] as unknown[])[1] as { description: string };
    expect(input.description.length).toBeLessThanOrEqual(180);
  });
});

describe("dismissFollowUpTodo", () => {
  it("dismisses this user's to-do", async () => {
    await dismissFollowUpTodo("u-1", "todo-1");

    expect(m.updateCommitment).toHaveBeenCalledWith("todo-1", "u-1", { status: "DISMISSED" });
  });
});

describe("settleFollowUpAfterFailedSend", () => {
  it("dismisses the to-do when nothing can have left", async () => {
    await settleFollowUpAfterFailedSend("u-1", "todo-1", { nothingLeft: true });

    expect(m.updateCommitment).toHaveBeenCalledWith("todo-1", "u-1", { status: "DISMISSED" });
  });

  it("keeps the to-do when the reply may have left", async () => {
    await settleFollowUpAfterFailedSend("u-1", "todo-1", { nothingLeft: false });

    expect(m.updateCommitment).not.toHaveBeenCalled();
  });

  it("reports a failed dismiss without throwing (the stray to-do is harmless)", async () => {
    m.updateCommitment.mockRejectedValueOnce(new Error("db down"));

    await expect(
      settleFollowUpAfterFailedSend("u-1", "todo-1", { nothingLeft: true }),
    ).resolves.toBeUndefined();
    expect(m.captureDbFailure).toHaveBeenCalledTimes(1);
  });
});
