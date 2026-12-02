/**
 * firstInThread: is a stored mail the first of its conversation, as far as
 * Klorn's stored mail shows? An unattended reply to a first message must not
 * thank the sender for a "reply" (the live test on 2026-12-01 did).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findFirst: vi.fn(),
  emailCount: vi.fn(),
  sentCount: vi.fn(),
}));

vi.mock("../db.js", () => {
  const prisma = {
    emailMessage: { findFirst: m.findFirst, count: m.emailCount },
    sentMessage: { count: m.sentCount },
  };
  return { prisma, db: prisma };
});

import { firstInThread } from "../mail/thread-position.js";

const RECEIVED = new Date("2026-12-01T08:37:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  m.findFirst.mockResolvedValue({ threadId: "t-1", receivedAt: RECEIVED });
  m.emailCount.mockResolvedValue(0);
  m.sentCount.mockResolvedValue(0);
});

describe("firstInThread", () => {
  it("is true when nothing earlier is stored in the conversation", async () => {
    expect(await firstInThread("u-1", "row-1")).toBe(true);
  });

  it("is false when earlier mail is stored in the conversation", async () => {
    m.emailCount.mockResolvedValue(1);

    expect(await firstInThread("u-1", "row-1")).toBe(false);
  });

  it("is false when the user or Klorn already wrote in the conversation", async () => {
    m.sentCount.mockResolvedValue(1);

    expect(await firstInThread("u-1", "row-1")).toBe(false);
  });

  it("counts only this user's mail before this one, never the mail itself", async () => {
    await firstInThread("u-1", "row-1");

    expect(m.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "row-1", userId: "u-1" } }),
    );
    expect(m.emailCount).toHaveBeenCalledWith({
      where: { userId: "u-1", threadId: "t-1", id: { not: "row-1" }, receivedAt: { lt: RECEIVED } },
    });
    expect(m.sentCount).toHaveBeenCalledWith({
      where: { userId: "u-1", threadId: "t-1", sentAt: { lt: RECEIVED } },
    });
  });

  it.each([
    ["the mail is gone", null],
    ["it has no conversation id", { threadId: null, receivedAt: RECEIVED }],
    ["its conversation id is blank", { threadId: "  ", receivedAt: RECEIVED }],
  ])("cannot tell (null) when %s", async (_label, row) => {
    m.findFirst.mockResolvedValue(row);

    expect(await firstInThread("u-1", "row-1")).toBeNull();
    expect(m.emailCount).not.toHaveBeenCalled();
  });
});
