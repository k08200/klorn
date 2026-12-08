/**
 * docs/design/mail-cleanup-actions.md (PR2, design §1, §5, §7): the action service.
 *   - acts only on the caller's own rows, each in its stored account; foreign ids
 *     come back NOT_FOUND;
 *   - mail that left the inbox loses its row and closes its attention items; not
 *     spam keeps the row and moves its labels;
 *   - the learning ledger is stamped only for an explicit selection;
 *   - the ledger answers the spam-lane suppression.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  run: vi.fn(),
  emailFindMany: vi.fn(),
  emailDeleteMany: vi.fn(async () => ({ count: 1 })),
  emailUpdateMany: vi.fn(async () => ({ count: 1 })),
  linkedFindMany: vi.fn(async () => [{ id: "acc-ol", provider: "OUTLOOK" }]),
  attentionFindMany: vi.fn(async () => [{ sourceId: "e1", tier: "INFO" }]),
  resolve: vi.fn(async () => {}),
  stamp: vi.fn(),
  batchCreate: vi.fn(async () => ({ id: "b1" })),
  batchUpdateMany: vi.fn(async () => ({ count: 1 })),
  batchDeleteMany: vi.fn(async () => ({ count: 0 })),
  itemUpdateMany: vi.fn(async (query: { where: { emailId?: { in: string[] } } }) => ({
    count: query.where.emailId?.in.length ?? 0,
  })),
  itemDeleteMany: vi.fn(async () => ({ count: 0 })),
  itemGroupBy: vi.fn(async () => [{ status: "DONE", _count: { _all: 2 } }]),
  itemFindMany: vi.fn(async () => []),
  planDeleteMany: vi.fn(async () => ({ count: 0 })),
  executeRaw: vi.fn(async () => 1),
  batchCount: vi.fn(async () => 0),
}));

vi.mock("../mail/mail-action-runners.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/mail-action-runners.js")>();
  return { ...original, runProviderStep: m.run };
});
vi.mock("../judge/attention-resolve.js", () => ({ resolveAttentionForEmails: m.resolve }));
vi.mock("../judge/user-outcome.js", () => ({ noteEmailOutcomes: m.stamp }));
vi.mock("../db.js", () => {
  const prisma = {
    emailMessage: {
      findMany: m.emailFindMany,
      deleteMany: m.emailDeleteMany,
      updateMany: m.emailUpdateMany,
    },
    linkedInboxAccount: { findMany: m.linkedFindMany },
    attentionItem: { findMany: m.attentionFindMany },
    $executeRaw: m.executeRaw,
    mailActionBatch: {
      count: m.batchCount,
      create: m.batchCreate,
      updateMany: m.batchUpdateMany,
      deleteMany: m.batchDeleteMany,
    },
    mailActionItem: {
      updateMany: m.itemUpdateMany,
      deleteMany: m.itemDeleteMany,
      groupBy: m.itemGroupBy,
      findMany: m.itemFindMany,
    },
    mailActionPlan: { deleteMany: m.planDeleteMany },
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

const { executeMailAction, MailActionBusyError, MailActionNotStartedError } = await import(
  "../mail/mail-actions.js"
);
const { suppressedProviderIds } = await import("../mail/mail-action-ledger.js");

const ROWS = [
  { id: "e1", gmailId: "gm-1", linkedInboxAccountId: null, labels: ["INBOX"] },
  {
    id: "e2",
    gmailId: "outlook:me@outlook.com:AAMk-2",
    linkedInboxAccountId: "acc-ol",
    labels: ["SPAM"],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  m.emailFindMany.mockResolvedValue(ROWS);
  m.run.mockImplementation(
    async (_u: string, _s: string, targets: Array<{ emailId: string }>) =>
      new Map(targets.map((t) => [t.emailId, { ok: true }])),
  );
});

describe("executeMailAction", () => {
  it("acts in each row's own account and reports foreign ids as NOT_FOUND", async () => {
    const result = await executeMailAction({
      userId: "u1",
      action: "archive",
      source: "UI",
      emailIds: ["e1", "e2", "someone-elses"],
      explicit: true,
    });
    expect(m.emailFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "u1", id: { in: ["e1", "e2", "someone-elses"] } },
      }),
    );
    const [, step, targets] = m.run.mock.calls[0];
    expect(step).toBe("archive");
    expect(targets).toEqual([
      expect.objectContaining({
        emailId: "e1",
        providerMessageId: "gm-1",
        linkedInboxAccountId: null,
        provider: "GOOGLE",
      }),
      expect.objectContaining({
        emailId: "e2",
        linkedInboxAccountId: "acc-ol",
        provider: "OUTLOOK",
      }),
    ]);
    expect(m.batchCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          items: {
            createMany: {
              data: [
                expect.objectContaining({
                  userId: "u1",
                  emailId: "e1",
                  priorTier: "INFO",
                  provider: "GOOGLE",
                }),
                expect.objectContaining({
                  userId: "u1",
                  emailId: "e2",
                  priorTier: null,
                  provider: "OUTLOOK",
                }),
              ],
            },
          },
        }),
      }),
    );
    expect(result).toEqual({
      batchId: "b1",
      status: "DONE",
      requested: 2,
      succeeded: 2,
      failed: [{ id: "someone-elses", code: "NOT_FOUND" }],
    });
  });

  it("removes the rows that left the inbox and closes their attention items; stamps an explicit pick", async () => {
    m.run.mockResolvedValueOnce(
      new Map([
        ["e1", { ok: true }],
        ["e2", { ok: false, code: "PROVIDER_RATE_LIMITED" }],
      ]),
    );
    const result = await executeMailAction({
      userId: "u1",
      action: "trash",
      source: "UI",
      emailIds: ["e1", "e2"],
      explicit: true,
    });
    expect(m.emailDeleteMany).toHaveBeenCalledWith({ where: { userId: "u1", id: { in: ["e1"] } } });
    expect(m.resolve).toHaveBeenCalledWith("u1", ["e1"], expect.any(Object));
    expect(m.stamp).toHaveBeenCalledWith("u1", ["e1"], "ARCHIVED");
    expect(result.failed).toEqual([{ id: "e2", code: "PROVIDER_RATE_LIMITED" }]);
    expect(m.itemUpdateMany).toHaveBeenCalledWith({
      where: { userId: "u1", batchId: "b1", emailId: { in: ["e2"] }, status: "IN_FLIGHT" },
      data: { status: "FAILED", failureCode: "PROVIDER_RATE_LIMITED" },
    });
  });

  it("never stamps a selector clean-up, and never stamps spam", async () => {
    await executeMailAction({
      userId: "u1",
      action: "archive",
      source: "UI",
      emailIds: ["e1"],
      explicit: false,
    });
    await executeMailAction({
      userId: "u1",
      action: "spam",
      source: "UI",
      emailIds: ["e1"],
      explicit: true,
    });
    expect(m.stamp).not.toHaveBeenCalled();
  });

  it("not spam keeps the row and moves its labels in ONE statement for all rows", async () => {
    m.emailFindMany.mockResolvedValueOnce([ROWS[1], ROWS[0]]);
    await executeMailAction({
      userId: "u1",
      action: "not_spam",
      source: "UI",
      emailIds: ["e2", "e1"],
      explicit: true,
    });
    expect(m.emailDeleteMany).not.toHaveBeenCalled();
    expect(m.resolve).not.toHaveBeenCalled();
    expect(m.emailUpdateMany).not.toHaveBeenCalled();
    expect(m.executeRaw).toHaveBeenCalledTimes(1);
    const sql = m.executeRaw.mock.calls[0]?.[0] as unknown as { sql: string; values: unknown[] };
    expect(sql.sql).toContain("array_remove");
    expect(sql.values).toEqual(expect.arrayContaining(["u1", "SPAM", "INBOX", "e2", "e1"]));
  });

  it("writes no batch when none of the ids is the caller's mail", async () => {
    m.emailFindMany.mockResolvedValueOnce([]);
    const result = await executeMailAction({
      userId: "u1",
      action: "trash",
      source: "UI",
      emailIds: ["theirs"],
      explicit: true,
    });
    expect(m.batchCreate).not.toHaveBeenCalled();
    expect(result).toEqual({
      batchId: null,
      status: "FAILED",
      requested: 0,
      succeeded: 0,
      failed: [{ id: "theirs", code: "NOT_FOUND" }],
    });
  });

  it("re-checks a plan's pinned mails: one starred since the dry run is not acted on", async () => {
    m.emailFindMany.mockResolvedValueOnce([
      { ...ROWS[0], isStarred: true },
      { ...ROWS[1], labels: ["INBOX"] },
    ]);
    const result = await executeMailAction({
      userId: "u1",
      action: "archive",
      source: "UI",
      emailIds: ["e1", "e2"],
      explicit: false,
      planGuard: { includeStarred: false },
    });
    const [, , targets] = m.run.mock.calls[0];
    expect(targets.map((t: { emailId: string }) => t.emailId)).toEqual(["e2"]);
    expect(result).toMatchObject({ failed: [{ id: "e1", code: "CHANGED" }] });
  });

  it("refuses a second background batch while one of the user's is still running", async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({
      id: `e${i}`,
      gmailId: `gm-${i}`,
      linkedInboxAccountId: null,
      labels: ["INBOX"],
      isStarred: false,
    }));
    m.emailFindMany.mockResolvedValueOnce(many);
    m.batchCount.mockResolvedValueOnce(1);
    await expect(
      executeMailAction({
        userId: "u1",
        action: "archive",
        source: "UI",
        emailIds: many.map((row) => row.id),
        explicit: false,
      }),
    ).rejects.toBeInstanceOf(MailActionBusyError);
    expect(m.batchCreate).not.toHaveBeenCalled();
  });

  it("returns the accepted batch for recovery if the local commit fails after the move", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.emailDeleteMany.mockRejectedValueOnce(new Error("pooler dropped"));
    const result = await executeMailAction({
      userId: "u1",
      action: "archive",
      source: "UI",
      emailIds: ["e1"],
      explicit: true,
    });
    expect(result).toMatchObject({ status: "RUNNING", batchId: "b1", succeeded: 0 });
  });
});

describe("failures around the batch", () => {
  const many = Array.from({ length: 101 }, (_, i) => ({
    id: `e${i}`,
    gmailId: `gm-${i}`,
    linkedInboxAccountId: null,
    labels: ["INBOX"],
    isStarred: false,
  }));
  const big = { userId: "u1", action: "archive" as const, source: "UI" as const, explicit: false };

  it("counts only background-sized running batches as busy (a small inline run never blocks)", async () => {
    m.emailFindMany.mockResolvedValueOnce(many);
    await executeMailAction({ ...big, emailIds: many.map((row) => row.id) });
    expect(m.batchCount).toHaveBeenCalledWith({
      where: { userId: "u1", status: "RUNNING", requested: { gt: 100 } },
    });
  });

  it("maps a lost race on the one-background-run index to busy", async () => {
    m.emailFindMany.mockResolvedValueOnce(many);
    m.batchCreate.mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }));
    await expect(
      executeMailAction({ ...big, emailIds: many.map((row) => row.id) }),
    ).rejects.toBeInstanceOf(MailActionBusyError);
  });

  it("a failure before any batch is written says the action never started", async () => {
    m.emailFindMany.mockRejectedValueOnce(new Error("pooler dropped"));
    await expect(executeMailAction({ ...big, emailIds: ["e1"] })).rejects.toBeInstanceOf(
      MailActionNotStartedError,
    );
  });

  it("keeps the in-flight record when the provider response is lost", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.run.mockRejectedValueOnce(new Error("response lost"));
    await expect(executeMailAction({ ...big, emailIds: ["e1"] })).resolves.toMatchObject({
      batchId: "b1",
      status: "RUNNING",
    });
    expect(m.itemUpdateMany).toHaveBeenCalledExactlyOnceWith({
      where: { userId: "u1", batchId: "b1", status: "PENDING", emailId: { in: ["e1", "e2"] } },
      data: { status: "IN_FLIGHT" },
    });
  });
});

describe("suppressedProviderIds", () => {
  it("asks only for live (not undone) leave-the-inbox actions of the last 30 days, owner-scoped", async () => {
    m.itemFindMany.mockResolvedValueOnce([{ providerMessageId: "gm-1" }] as never);
    const now = new Date("2026-11-28T00:00:00Z");
    const ids = await suppressedProviderIds("u1", ["gm-1", "gm-2"], now);
    expect(ids).toEqual(new Set(["gm-1"]));
    expect(m.itemFindMany).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        providerMessageId: { in: ["gm-1", "gm-2"] },
        status: "DONE",
        createdAt: { gte: new Date("2026-10-29T00:00:00Z") },
        batch: { action: { in: ["trash", "archive", "spam"] }, undoneAt: null },
      },
      select: { providerMessageId: true },
    });
  });

  it("makes no query for no ids", async () => {
    expect(await suppressedProviderIds("u1", [])).toEqual(new Set());
    expect(m.itemFindMany).not.toHaveBeenCalled();
  });
});
