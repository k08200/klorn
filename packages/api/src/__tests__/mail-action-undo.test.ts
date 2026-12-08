/**
 * docs/design/mail-cleanup-actions.md (PR2, design §7): undo of a batch.
 *   - the inverse step in each item's stored account;
 *   - a restored mail is re-created under its OLD id with no fresh judge, and the
 *     attention item this batch closed re-opens;
 *   - a running, undone or expired batch is refused; another user's is not found;
 *   - a partial undo stays open for a retry.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  run: vi.fn(),
  batchFindFirst: vi.fn(),
  batchUpdateMany: vi.fn(async () => ({ count: 1 })),
  itemFindMany: vi.fn(),
  itemUpdateMany: vi.fn(async () => ({ count: 1 })),
  attentionUpdateMany: vi.fn(async () => ({ count: 1 })),
  syncGmail: vi.fn(async () => ({ emailId: "e1" })),
  syncOutlook: vi.fn(async () => ({ emailId: "e2" })),
  executeRaw: vi.fn(async () => 1),
}));

vi.mock("../mail/mail-action-runners.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/mail-action-runners.js")>();
  return { ...original, runProviderStep: m.run };
});
vi.mock("../mail/email-sync.js", () => ({ syncEmailByGmailId: m.syncGmail }));
vi.mock("../mail/outlook-accounts.js", () => ({ syncOutlookMessageForUser: m.syncOutlook }));
vi.mock("../db.js", () => {
  const prisma = {
    $executeRaw: m.executeRaw,
    mailActionBatch: { findFirst: m.batchFindFirst, updateMany: m.batchUpdateMany },
    mailActionItem: { findMany: m.itemFindMany, updateMany: m.itemUpdateMany },
    attentionItem: { updateMany: m.attentionUpdateMany },
  };
  return { prisma, db: prisma };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { undoMailBatch } = await import("../mail/mail-action-undo.js");

const NOW = new Date("2026-11-28T12:00:00Z");
const CREATED = new Date("2026-11-28T11:00:00Z");
const BATCH = {
  action: "archive",
  status: "DONE",
  undoneAt: null,
  undoExpiresAt: new Date("2026-12-28T11:00:00Z"),
  createdAt: CREATED,
};
const ITEMS = [
  { emailId: "e1", providerMessageId: "gm-1", linkedInboxAccountId: null, provider: "GOOGLE" },
  {
    emailId: "e2",
    providerMessageId: "outlook:me@outlook.com:A2",
    linkedInboxAccountId: "acc-ol",
    provider: "OUTLOOK",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  m.batchFindFirst.mockResolvedValue(BATCH);
  m.itemFindMany.mockResolvedValue(ITEMS);
  m.run.mockResolvedValue(
    new Map([
      ["e1", { ok: true }],
      ["e2", { ok: true }],
    ]),
  );
});

describe("undoMailBatch", () => {
  it("runs the inverse in each item's account and restores rows under their old ids, no judge", async () => {
    const out = await undoMailBatch("u1", "b1", { now: NOW });
    expect(out).toEqual({ kind: "done", restored: 2, failed: [], late: 0 });
    expect(m.batchFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "b1", userId: "u1" } }),
    );
    expect(m.run.mock.calls[0][1]).toBe("unarchive");
    expect(m.syncGmail).toHaveBeenCalledWith("u1", "gm-1", null, { restoreEmailId: "e1" });
    expect(m.syncOutlook).toHaveBeenCalledWith("u1", "acc-ol", "outlook:me@outlook.com:A2", {
      restoreEmailId: "e2",
    });
    expect(m.attentionUpdateMany).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        source: "EMAIL",
        sourceId: { in: ["e1", "e2"] },
        status: "RESOLVED",
        resolvedAt: { gte: CREATED },
      },
      data: { status: "OPEN", resolvedAt: null },
    });
    // Claimed first, so a second undo of the same batch cannot run alongside.
    expect(m.batchUpdateMany.mock.calls[0]).toEqual([
      {
        where: {
          id: "b1",
          userId: "u1",
          undoneAt: null,
          OR: [
            { status: { in: ["DONE", "PARTIAL", "FAILED"] } },
            { status: "UNDOING", claimedAt: { lt: new Date(NOW.getTime() - 15 * 60_000) } },
          ],
        },
        // A block's arrival batch is detached (dayKey) as its undo starts.
        data: { status: "UNDOING", claimedAt: NOW, dayKey: null },
      },
    ]);
    expect(m.batchUpdateMany).toHaveBeenLastCalledWith({
      where: { id: "b1", userId: "u1" },
      data: { undoneAt: NOW, status: "UNDONE", claimedAt: null },
    });
  });

  it.each([
    ["running", { status: "RUNNING" }, "BATCH_RUNNING"],
    ["undone", { undoneAt: CREATED }, "ALREADY_UNDONE"],
    ["expired", { undoExpiresAt: new Date("2026-11-28T11:59:00Z") }, "UNDO_EXPIRED"],
  ] as const)("refuses a %s batch", async (_name, over, code) => {
    m.batchFindFirst.mockResolvedValueOnce({ ...BATCH, ...over });
    expect(await undoMailBatch("u1", "b1", { now: NOW })).toEqual({ kind: "refused", code });
    expect(m.run).not.toHaveBeenCalled();
  });

  it("refuses an undo another request is running (the claim is taken)", async () => {
    m.batchUpdateMany.mockResolvedValueOnce({ count: 0 });
    expect(await undoMailBatch("u1", "b1", { now: NOW })).toEqual({
      kind: "refused",
      code: "UNDO_RUNNING",
    });
    expect(m.run).not.toHaveBeenCalled();
  });

  it("answers not found for an action the caller may not run (the spam flag off)", async () => {
    m.batchFindFirst.mockResolvedValueOnce({ ...BATCH, action: "spam" });
    const allow = (action: string) => action !== "spam";
    expect(await undoMailBatch("u1", "b1", { now: NOW, allow })).toEqual({ kind: "not_found" });
    expect(m.run).not.toHaveBeenCalled();
  });

  it("undoes more than 100 mails in the background, in chunks", async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({
      emailId: `e${i}`,
      providerMessageId: `gm-${i}`,
      linkedInboxAccountId: null,
      provider: "GOOGLE",
    }));
    m.itemFindMany.mockImplementation(async (args: { take?: number }) =>
      args.take ? many.slice(0, args.take) : many,
    );
    m.run.mockImplementation(
      async (_u: string, _s: string, targets: Array<{ emailId: string }>) => {
        // The chunk is done: later pages are empty.
        m.itemFindMany.mockResolvedValue([]);
        return new Map(targets.map((t) => [t.emailId, { ok: true }]));
      },
    );
    expect(await undoMailBatch("u1", "b1", { now: NOW })).toEqual({ kind: "running" });
    await vi.waitFor(() => expect(m.run).toHaveBeenCalledTimes(1));
    expect((m.run.mock.calls[0][2] as unknown[]).length).toBe(100);
  });

  it("an inline undo that throws gives the claim back (PARTIAL), never a 15-minute lock", async () => {
    m.run.mockRejectedValueOnce(new Error("pooler dropped"));
    await expect(undoMailBatch("u1", "b1", { now: NOW })).rejects.toThrow("pooler dropped");
    expect(m.batchUpdateMany).toHaveBeenLastCalledWith({
      where: { id: "b1", userId: "u1" },
      data: { status: "PARTIAL", claimedAt: null },
    });
  });

  it("answers not found for another user's batch", async () => {
    m.batchFindFirst.mockResolvedValueOnce(null);
    expect(await undoMailBatch("u1", "theirs", { now: NOW })).toEqual({ kind: "not_found" });
  });

  it("leaves a partial undo open for a retry (and retries UNDO_FAILED items)", async () => {
    m.run.mockResolvedValueOnce(
      new Map([
        ["e1", { ok: true }],
        ["e2", { ok: false, code: "PROVIDER_RATE_LIMITED" }],
      ]),
    );
    const out = await undoMailBatch("u1", "b1", { now: NOW });
    expect(out).toMatchObject({
      kind: "done",
      restored: 1,
      failed: [{ id: "e2", code: "PROVIDER_RATE_LIMITED" }],
    });
    // Not undone: back to PARTIAL and unclaimed, so the user can retry.
    expect(m.batchUpdateMany).toHaveBeenLastCalledWith({
      where: { id: "b1", userId: "u1" },
      data: { status: "PARTIAL", claimedAt: null },
    });
    expect(m.itemFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "u1", batchId: "b1", status: { in: ["DONE", "UNDO_FAILED"] } },
      }),
    );
  });

  it("puts a not-spam mail back in spam by its labels (its row never left)", async () => {
    m.batchFindFirst.mockResolvedValueOnce({ ...BATCH, action: "not_spam" });
    m.itemFindMany.mockResolvedValueOnce([ITEMS[0]]);
    m.run.mockResolvedValueOnce(new Map([["e1", { ok: true }]]));
    await undoMailBatch("u1", "b1", { now: NOW });
    expect(m.run.mock.calls[0][1]).toBe("markSpam");
    expect(m.syncGmail).not.toHaveBeenCalled();
    // One statement: INBOX out, SPAM in.
    const sql = m.executeRaw.mock.calls[0]?.[0] as unknown as { values: unknown[] };
    expect(sql.values).toEqual(expect.arrayContaining(["u1", "INBOX", "SPAM", "e1"]));
  });
});
