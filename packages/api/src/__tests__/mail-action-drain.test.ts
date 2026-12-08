/**
 * docs/design/mail-cleanup-actions.md (PR2): background runs. A batch already
 * queued or running in this process is not queued again by the next look at the
 * list; a run older than a day is closed (its unrun mails FAILED) instead of
 * resumed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  batchFindMany: vi.fn(),
  batchFindFirst: vi.fn(),
  batchUpdateMany: vi.fn(async () => ({ count: 1 })),
  itemFindMany: vi.fn(async () => []),
  itemUpdateMany: vi.fn(async () => ({ count: 0 })),
  groupBy: vi.fn(async () => []),
  runChunk: vi.fn(),
}));

vi.mock("../mail/mail-action-apply.js", () => ({
  INLINE_LIMIT: 100,
  runChunk: m.runChunk,
  recoverChunk: vi.fn(),
}));
vi.mock("../db.js", () => {
  const prisma = {
    mailActionBatch: {
      findMany: m.batchFindMany,
      findFirst: m.batchFindFirst,
      updateMany: m.batchUpdateMany,
    },
    mailActionItem: { findMany: m.itemFindMany, updateMany: m.itemUpdateMany, groupBy: m.groupBy },
  };
  return {
    prisma: {
      ...prisma,
      $transaction: async (work: (db: typeof prisma) => unknown) => work(prisma),
    },
    db: prisma,
    INTERACTIVE_TX_OPTIONS: {},
  };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { resumeStaleBatches } = await import("../mail/mail-action-drain.js");

const NOW = new Date("2026-12-05T12:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  m.batchUpdateMany.mockResolvedValue({ count: 1 });
  m.batchFindFirst.mockResolvedValue({
    action: "archive",
    claimToken: null,
    claimedAt: null,
    createdAt: new Date("2026-12-05T11:00:00Z"),
  });
});

describe("resumeStaleBatches", () => {
  it("queues a stale batch once, however often the list is looked at", async () => {
    let release: () => void = () => {};
    m.itemFindMany.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve([]);
        }),
    );
    m.batchFindMany.mockResolvedValue([{ id: "b1", userId: "u1" }]);
    const first = resumeStaleBatches("u1", NOW);
    await resumeStaleBatches("u1", NOW);
    await resumeStaleBatches("u1", NOW);
    await vi.waitFor(() => expect(m.itemFindMany).toHaveBeenCalledTimes(1));
    const claims = m.batchUpdateMany.mock.calls.filter(
      (call) => typeof (call[0] as { data: { claimToken?: unknown } }).data.claimToken === "string",
    );
    expect(claims).toHaveLength(1);
    release();
    await first;
  });

  it("closes a run older than a day instead of resuming it", async () => {
    m.batchFindMany.mockResolvedValue([{ id: "b-old", userId: "u1" }]);
    m.batchFindFirst.mockResolvedValue({
      action: "archive",
      claimToken: null,
      claimedAt: null,
      createdAt: new Date("2026-12-03T00:00:00Z"),
    });
    await resumeStaleBatches("u1", NOW);
    expect(m.itemUpdateMany).toHaveBeenCalledWith({
      where: { userId: "u1", batchId: "b-old", status: "PENDING" },
      data: { status: "FAILED", failureCode: "ABANDONED" },
    });
    expect(m.runChunk).not.toHaveBeenCalled();
  });
});
