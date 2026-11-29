/**
 * At most one unattended reply per conversation per 24h (epic #1844, founder
 * decision 6; PR1b). The slot is one hidden claim row per (inbox, thread),
 * unique on (userId, dedupeKey), so two overlapping ticks, or the rule path and
 * auto mode at once, can never both take it:
 *   - no row: the create wins (P2002 for the loser);
 *   - a row older than 24h: one conditional update moves it to now, and only
 *     the caller whose update matched has the slot;
 *   - a row within 24h: held.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const notification = vi.hoisted(() => ({
  create: vi.fn(),
  updateMany: vi.fn(),
  deleteMany: vi.fn(),
}));
const emailMessage = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { notification, emailMessage } }));

import { HIDDEN_CLAIM_TYPE, REPLY_LEDGER_PREFIX } from "../agentcore/auto-reply-ledger-keys.js";
import {
  claimThreadSlot,
  claimThreadSlotForEmail,
  releaseThreadSlotForEmail,
  THREAD_SLOT_PREFIX,
  THREAD_SLOT_WINDOW_MS,
  threadSlotKey,
} from "../agentcore/unattended-thread-slot.js";

const NOW = new Date("2026-11-30T12:00:00Z");
const unique = () => Object.assign(new Error("unique"), { code: "P2002" });

beforeEach(() => {
  notification.create.mockReset();
  notification.updateMany.mockReset();
  notification.deleteMany.mockReset();
  emailMessage.findFirst.mockReset();
});

describe("threadSlotKey", () => {
  it("names the inbox and the thread, never the ledger prefix (the daily cap must not count it)", () => {
    expect(threadSlotKey(null, "t1")).toBe(`${THREAD_SLOT_PREFIX}primary:t1`);
    expect(threadSlotKey("lia-1", "t1")).toBe(`${THREAD_SLOT_PREFIX}lia-1:t1`);
    expect(threadSlotKey(null, "t1").startsWith(REPLY_LEDGER_PREFIX)).toBe(false);
  });
});

describe("claimThreadSlot", () => {
  it("takes a free thread with one hidden, read claim row", async () => {
    notification.create.mockResolvedValue({ id: "n1" });
    await expect(
      claimThreadSlot("u1", { threadId: "t1", linkedInboxAccountId: null }, NOW),
    ).resolves.toBe("claimed");
    const data = notification.create.mock.calls[0]?.[0].data;
    expect(data).toMatchObject({
      userId: "u1",
      type: HIDDEN_CLAIM_TYPE,
      isRead: true,
      dedupeKey: threadSlotKey(null, "t1"),
      createdAt: NOW,
    });
    expect(notification.updateMany).not.toHaveBeenCalled();
  });

  it("re-takes a thread whose last reply is older than 24h, atomically", async () => {
    notification.create.mockRejectedValue(unique());
    notification.updateMany.mockResolvedValue({ count: 1 });
    await expect(
      claimThreadSlot("u1", { threadId: "t1", linkedInboxAccountId: "lia-1" }, NOW),
    ).resolves.toBe("claimed");
    expect(notification.updateMany).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        dedupeKey: threadSlotKey("lia-1", "t1"),
        createdAt: { lt: new Date(NOW.getTime() - THREAD_SLOT_WINDOW_MS) },
      },
      data: { createdAt: NOW },
    });
  });

  it("is held when the thread had an unattended reply within 24h (or a racer just took it)", async () => {
    notification.create.mockRejectedValue(unique());
    notification.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      claimThreadSlot("u1", { threadId: "t1", linkedInboxAccountId: null }, NOW),
    ).resolves.toBe("held");
  });

  it("is thread-unknown for a mail without a conversation id, and writes nothing", async () => {
    await expect(
      claimThreadSlot("u1", { threadId: null, linkedInboxAccountId: null }, NOW),
    ).resolves.toBe("thread-unknown");
    await expect(
      claimThreadSlot("u1", { threadId: "  ", linkedInboxAccountId: null }, NOW),
    ).resolves.toBe("thread-unknown");
    expect(notification.create).not.toHaveBeenCalled();
  });

  it("propagates any other database error (the caller must not send)", async () => {
    notification.create.mockRejectedValue(new Error("db down"));
    await expect(
      claimThreadSlot("u1", { threadId: "t1", linkedInboxAccountId: null }, NOW),
    ).rejects.toThrow("db down");
  });
});

describe("claimThreadSlotForEmail", () => {
  it("claims the thread of the user's own source row (by row id or provider id)", async () => {
    emailMessage.findFirst.mockResolvedValue({ threadId: "t9", linkedInboxAccountId: "lia-2" });
    notification.create.mockResolvedValue({ id: "n1" });
    await expect(claimThreadSlotForEmail("u1", "email-1", NOW)).resolves.toBe("claimed");
    expect(emailMessage.findFirst).toHaveBeenCalledWith({
      where: { userId: "u1", OR: [{ id: "email-1" }, { gmailId: "email-1" }] },
      select: { threadId: true, linkedInboxAccountId: true },
    });
    expect(notification.create.mock.calls[0]?.[0].data.dedupeKey).toBe(
      threadSlotKey("lia-2", "t9"),
    );
  });

  it("is thread-unknown when the source row is gone", async () => {
    emailMessage.findFirst.mockResolvedValue(null);
    await expect(claimThreadSlotForEmail("u1", "email-1", NOW)).resolves.toBe("thread-unknown");
    expect(notification.create).not.toHaveBeenCalled();
  });
});

describe("releaseThreadSlotForEmail", () => {
  it("deletes only the row this claim wrote (same key, same instant)", async () => {
    emailMessage.findFirst.mockResolvedValue({ threadId: "t9", linkedInboxAccountId: null });
    notification.deleteMany.mockResolvedValue({ count: 1 });
    await releaseThreadSlotForEmail("u1", "email-1", NOW);
    expect(notification.deleteMany).toHaveBeenCalledWith({
      where: { userId: "u1", dedupeKey: threadSlotKey(null, "t9"), createdAt: NOW },
    });
  });

  it("does nothing for a source row that is gone or has no thread", async () => {
    emailMessage.findFirst.mockResolvedValueOnce(null);
    await releaseThreadSlotForEmail("u1", "email-1", NOW);
    emailMessage.findFirst.mockResolvedValueOnce({ threadId: null, linkedInboxAccountId: null });
    await releaseThreadSlotForEmail("u1", "email-1", NOW);
    expect(notification.deleteMany).not.toHaveBeenCalled();
  });
});
