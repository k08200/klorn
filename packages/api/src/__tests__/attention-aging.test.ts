/**
 * Attention aging sweep (judge/attention-aging.ts) — pins the conservative
 * policy: resolve acted-elsewhere EMAIL items (email gone, or out of every
 * folder Klorn reads: INBOX, and SPAM for spam-lane intake), age out SILENT
 * (14d) and QUEUE/null-tier (30d), NEVER touch PUSH/AUTO or non-EMAIL sources
 * through the age path, and stamp every resolution with its rule so the sweep
 * can be undone.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Item = { id: string; userId: string; sourceId: string };
type Mail = { id: string; userId: string; labels: string[] };

const m = vi.hoisted(() => ({
  captureError: vi.fn(),
  attentionFindMany: vi.fn(async (_args: unknown): Promise<Item[]> => []),
  attentionUpdateMany: vi.fn(async () => ({ count: 0 })),
  emailFindMany: vi.fn(async (_args: unknown): Promise<Mail[]> => []),
}));

vi.mock("../db.js", () => {
  /** The page statement (values: the cursor twice, the page size, the folders); its SQL has a Postgres test. */
  const $queryRaw = async ({
    values,
  }: {
    values: [string | null, string | null, number, string[]];
  }) => {
    const [after, , take, folders] = values;
    const items = await m.attentionFindMany({
      where: { status: "OPEN", source: "EMAIL", ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: "asc" },
      take,
    });
    const mails = await m.emailFindMany({
      where: {
        id: { in: items.map((i) => i.sourceId) },
        userId: { in: [...new Set(items.map((i) => i.userId))] },
      },
    });
    const live = ({ userId, sourceId }: Item) =>
      mails.some(
        (e) =>
          e.id === sourceId && e.userId === userId && e.labels.some((l) => folders.includes(l)),
      );
    const actedIds = items.filter((i) => !live(i)).map((i) => i.id);
    return [{ read: items.length, lastId: items.at(-1)?.id ?? null, actedIds }];
  };
  const prisma = {
    $queryRaw,
    attentionItem: { updateMany: m.attentionUpdateMany },
  };
  return { prisma, db: prisma };
});
vi.mock("../sentry.js", () => ({ captureError: m.captureError }));

const {
  sweepAttentionAging,
  _resetActedScanCursorForTests,
  AGING_REASON_PREFIX,
  AGING_RESOLVED_REASON,
  ACTED_SCAN_PAGE,
  ACTED_SCAN_MAX_PAGES,
  SILENT_MAX_AGE_DAYS,
  QUEUE_MAX_AGE_DAYS,
} = await import("../judge/attention-aging.js");

const NOW = new Date("2026-08-10T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

type UpdateArgs = { where: Record<string, unknown>; data: Record<string, unknown> };
const updateCalls = (): UpdateArgs[] =>
  m.attentionUpdateMany.mock.calls.map((c) => (c as unknown as [UpdateArgs])[0]);
/** The acted-path write: the only updateMany keyed by an explicit id list. */
const actedCall = (): UpdateArgs | undefined => updateCalls().find((c) => "id" in c.where);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ATTENTION_AGING_ENABLED", "true");
  _resetActedScanCursorForTests();
  m.attentionFindMany.mockResolvedValue([]);
  m.attentionUpdateMany.mockResolvedValue({ count: 0 });
  m.emailFindMany.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sweepAttentionAging — flag", () => {
  it("is a no-op while ATTENTION_AGING_ENABLED is off: no read, no write", async () => {
    vi.stubEnv("ATTENTION_AGING_ENABLED", "");

    const result = await sweepAttentionAging(NOW);

    expect(result).toEqual({ resolvedActed: 0, resolvedAged: 0 });
    expect(m.attentionFindMany).not.toHaveBeenCalled();
    expect(m.emailFindMany).not.toHaveBeenCalled();
    expect(m.attentionUpdateMany).not.toHaveBeenCalled();
  });
});

describe("sweepAttentionAging — acted elsewhere", () => {
  it("resolves items whose email vanished or left the INBOX, stamped as acted; keeps live INBOX mail", async () => {
    m.attentionFindMany.mockResolvedValueOnce([
      { id: "att-archived", userId: "u2", sourceId: "em-archived" },
      { id: "att-gone", userId: "u1", sourceId: "em-gone" },
      { id: "att-live", userId: "u1", sourceId: "em-live" },
    ]);
    m.emailFindMany.mockResolvedValueOnce([
      { id: "em-archived", userId: "u2", labels: ["ARCHIVE"] },
      { id: "em-live", userId: "u1", labels: ["INBOX", "UNREAD"] },
    ]);
    m.attentionUpdateMany.mockResolvedValueOnce({ count: 2 });

    const result = await sweepAttentionAging(NOW);

    expect(actedCall()).toEqual({
      where: { id: { in: ["att-archived", "att-gone"] }, status: "OPEN" },
      data: {
        status: "RESOLVED",
        resolvedAt: NOW,
        resolvedReason: AGING_RESOLVED_REASON.ACTED,
      },
    });
    expect(result.resolvedActed).toBe(2);
    // Every sweep query stays user-scoped (reconcile-path invariant).
    expect(m.emailFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: { in: ["u2", "u1"] } }),
      }),
    );
  });

  it("reads an item's mail only from its own user's row", async () => {
    m.attentionFindMany.mockResolvedValueOnce([
      { id: "att-u1", userId: "u1", sourceId: "em-shared" },
    ]);
    // A row with that id under another user says nothing about u1's mail.
    m.emailFindMany.mockResolvedValueOnce([{ id: "em-shared", userId: "u2", labels: ["INBOX"] }]);
    m.attentionUpdateMany.mockResolvedValueOnce({ count: 1 });

    await sweepAttentionAging(NOW);

    expect(actedCall()?.where).toEqual({ id: { in: ["att-u1"] }, status: "OPEN" });
  });

  it("keeps a spam-lane item that is still in SPAM open — Klorn surfaced it on purpose", async () => {
    m.attentionFindMany.mockResolvedValueOnce([
      { id: "att-rescued", userId: "u1", sourceId: "em-rescued" },
    ]);
    m.emailFindMany.mockResolvedValueOnce([
      { id: "em-rescued", userId: "u1", labels: ["SPAM", "UNREAD"] },
    ]);

    const result = await sweepAttentionAging(NOW);

    expect(actedCall()).toBeUndefined();
    expect(result.resolvedActed).toBe(0);
  });

  it("resolves a spam-lane item the user moved out of SPAM to the trash, or deleted", async () => {
    m.attentionFindMany.mockResolvedValueOnce([
      { id: "att-spam-trashed", userId: "u1", sourceId: "em-spam-trashed" },
      { id: "att-spam-deleted", userId: "u1", sourceId: "em-spam-deleted" },
      { id: "att-spam-kept", userId: "u1", sourceId: "em-spam-kept" },
    ]);
    m.emailFindMany.mockResolvedValueOnce([
      { id: "em-spam-trashed", userId: "u1", labels: ["TRASH"] },
      { id: "em-spam-kept", userId: "u1", labels: ["SPAM"] },
    ]);
    m.attentionUpdateMany.mockResolvedValueOnce({ count: 2 });

    const result = await sweepAttentionAging(NOW);

    expect(actedCall()?.where).toEqual({
      id: { in: ["att-spam-trashed", "att-spam-deleted"] },
      status: "OPEN",
    });
    expect(actedCall()?.data.resolvedReason).toBe(AGING_RESOLVED_REASON.ACTED);
    expect(result.resolvedActed).toBe(2);
  });

  it("keeps a spam-lane item the user marked not-spam (back in INBOX) open", async () => {
    m.attentionFindMany.mockResolvedValueOnce([
      { id: "att-not-spam", userId: "u1", sourceId: "em-not-spam" },
    ]);
    m.emailFindMany.mockResolvedValueOnce([{ id: "em-not-spam", userId: "u1", labels: ["INBOX"] }]);

    await sweepAttentionAging(NOW);

    expect(actedCall()).toBeUndefined();
  });

  it("only ever scans OPEN EMAIL items for the acted path, in id order", async () => {
    await sweepAttentionAging(NOW);
    expect(m.attentionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: "OPEN", source: "EMAIL" },
        orderBy: { id: "asc" },
        take: ACTED_SCAN_PAGE,
      }),
    );
  });
});

describe("sweepAttentionAging — acted-path paging", () => {
  const pageOf = (tag: string, length = ACTED_SCAN_PAGE) =>
    Array.from({ length }, (_, i) => ({
      id: `${tag}-${String(i).padStart(4, "0")}`,
      userId: "u1",
      sourceId: `em-${tag}-${i}`,
    }));
  const scanWhere = (call: number) =>
    (m.attentionFindMany.mock.calls[call] as unknown as [UpdateArgs])[0].where;
  /** Every mail asked for is still in the INBOX. */
  const allLive = () =>
    m.emailFindMany.mockImplementation(async (args: unknown) => {
      const ids = (args as { where: { id: { in: string[] } } }).where.id.in;
      return ids.map((id) => ({ id, userId: "u1", labels: ["INBOX"] }));
    });

  it("pages past a full page of still-live items instead of rescanning the same head every tick", async () => {
    const livePage = pageOf("a");
    m.attentionFindMany
      .mockResolvedValueOnce(livePage)
      .mockResolvedValueOnce([{ id: "b-0000", userId: "u1", sourceId: "em-archived" }]);
    m.emailFindMany
      .mockResolvedValueOnce(
        livePage.map((i) => ({ id: i.sourceId, userId: "u1", labels: ["INBOX"] })),
      )
      .mockResolvedValueOnce([{ id: "em-archived", userId: "u1", labels: [] }]);
    m.attentionUpdateMany.mockResolvedValueOnce({ count: 1 });

    const result = await sweepAttentionAging(NOW);

    expect(m.attentionFindMany).toHaveBeenCalledTimes(2);
    expect(scanWhere(1)).toEqual({
      status: "OPEN",
      source: "EMAIL",
      id: { gt: livePage.at(-1)?.id },
    });
    expect(actedCall()?.where).toEqual({ id: { in: ["b-0000"] }, status: "OPEN" });
    expect(result.resolvedActed).toBe(1);
  });

  it("continues each page from the last id of the one before, stops at the page budget, and resumes there next tick", async () => {
    const pages = Array.from({ length: ACTED_SCAN_MAX_PAGES }, (_, n) =>
      pageOf(`p${String(n).padStart(3, "0")}`),
    );
    m.attentionFindMany.mockImplementation(
      async () => pages[m.attentionFindMany.mock.calls.length - 1] ?? [],
    );
    allLive();

    await sweepAttentionAging(NOW);
    expect(m.attentionFindMany).toHaveBeenCalledTimes(ACTED_SCAN_MAX_PAGES);
    expect(scanWhere(0)).toEqual({ status: "OPEN", source: "EMAIL" });
    for (let n = 1; n < ACTED_SCAN_MAX_PAGES; n++) {
      expect(scanWhere(n)).toEqual({
        status: "OPEN",
        source: "EMAIL",
        id: { gt: pages[n - 1]?.at(-1)?.id },
      });
    }

    m.attentionFindMany.mockReset();
    m.attentionFindMany.mockResolvedValue([]);
    await sweepAttentionAging(NOW);
    expect(scanWhere(0)).toEqual({
      status: "OPEN",
      source: "EMAIL",
      id: { gt: pages.at(-1)?.at(-1)?.id },
    });
  });

  it("starts over from the head when one tick's scan reaches the end", async () => {
    m.attentionFindMany.mockResolvedValueOnce([{ id: "att-a", userId: "u1", sourceId: "em-a" }]);
    allLive();
    await sweepAttentionAging(NOW);
    expect(m.attentionFindMany).toHaveBeenCalledTimes(1);

    m.attentionFindMany.mockClear();
    await sweepAttentionAging(NOW);
    expect(scanWhere(0)).toEqual({ status: "OPEN", source: "EMAIL" });
  });

  it("wraps within the tick when it resumed mid-way and reached the end", async () => {
    const full = pageOf("a");
    // Tick 1 stops after one good page (the next one fails): the cursor is mid-way.
    m.attentionFindMany.mockResolvedValueOnce(full).mockRejectedValueOnce(new Error("timeout"));
    allLive();
    await sweepAttentionAging(NOW);

    m.attentionFindMany.mockReset();
    m.attentionFindMany
      .mockResolvedValueOnce([]) // nothing after the cursor: the end
      .mockResolvedValueOnce([{ id: "a-0000", userId: "u1", sourceId: "em-a-0" }]); // the head
    await sweepAttentionAging(NOW);

    expect(m.attentionFindMany).toHaveBeenCalledTimes(2);
    expect(scanWhere(0)).toEqual({ status: "OPEN", source: "EMAIL", id: { gt: full.at(-1)?.id } });
    expect(scanWhere(1)).toEqual({ status: "OPEN", source: "EMAIL" });
  });

  it("does not rescan the head in a tick that began at the head", async () => {
    m.attentionFindMany
      .mockResolvedValueOnce(pageOf("a"))
      .mockResolvedValueOnce([{ id: "b-0000", userId: "u1", sourceId: "em-b-0" }]);
    allLive();

    await sweepAttentionAging(NOW);

    expect(m.attentionFindMany).toHaveBeenCalledTimes(2);
  });

  it("a failed page is reported, keeps the cursor at the last good page, and the age-out still runs", async () => {
    const good = pageOf("a");
    m.attentionFindMany
      .mockResolvedValueOnce(good)
      .mockRejectedValueOnce(new Error("connection reset"));
    allLive();

    const result = await sweepAttentionAging(NOW);

    expect(result.resolvedActed).toBe(0);
    expect(m.captureError).toHaveBeenCalledTimes(1);
    // The three age-out writes ran despite the failure.
    expect(updateCalls().filter((c) => "tier" in c.where)).toHaveLength(3);

    m.attentionFindMany.mockReset();
    m.attentionFindMany.mockResolvedValue([]);
    await sweepAttentionAging(NOW);
    expect(scanWhere(0)).toEqual({ status: "OPEN", source: "EMAIL", id: { gt: good.at(-1)?.id } });
  });
});

describe("sweepAttentionAging — age-out", () => {
  it("ages SILENT after 14d and QUEUE + legacy null tier after 30d — nothing else", async () => {
    await sweepAttentionAging(NOW);

    const ageCalls = updateCalls().map((c) => c.where);
    expect(ageCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "OPEN",
          source: "EMAIL",
          tier: "SILENT",
          surfacedAt: { lt: new Date(NOW.getTime() - SILENT_MAX_AGE_DAYS * DAY_MS) },
        }),
        expect.objectContaining({
          status: "OPEN",
          source: "EMAIL",
          tier: { in: ["QUEUE"] },
          surfacedAt: { lt: new Date(NOW.getTime() - QUEUE_MAX_AGE_DAYS * DAY_MS) },
        }),
        expect.objectContaining({
          status: "OPEN",
          source: "EMAIL",
          tier: null,
          surfacedAt: { lt: new Date(NOW.getTime() - QUEUE_MAX_AGE_DAYS * DAY_MS) },
        }),
      ]),
    );
    // PUSH/AUTO must never appear in any age-out where clause.
    for (const where of ageCalls) {
      expect(where.tier === "PUSH" || where.tier === "AUTO").toBe(false);
    }
  });

  it("stamps each age rule with its own reason so a rollback can target one rule", async () => {
    await sweepAttentionAging(NOW);

    const reasonByTier = new Map(
      updateCalls().map((c) => [JSON.stringify(c.where.tier), c.data.resolvedReason]),
    );
    expect(reasonByTier.get(JSON.stringify("SILENT"))).toBe(AGING_RESOLVED_REASON.SILENT);
    expect(reasonByTier.get(JSON.stringify({ in: ["QUEUE"] }))).toBe(AGING_RESOLVED_REASON.QUEUE);
    expect(reasonByTier.get(JSON.stringify(null))).toBe(AGING_RESOLVED_REASON.QUEUE);
    for (const call of updateCalls()) {
      expect(call.data).toEqual({
        status: "RESOLVED",
        resolvedAt: NOW,
        resolvedReason: expect.any(String),
      });
    }
  });

  it("uses one shared prefix for every aging reason (the rollback key)", () => {
    expect(AGING_REASON_PREFIX).toBe("aging:");
    for (const reason of Object.values(AGING_RESOLVED_REASON)) {
      expect(reason.startsWith(AGING_REASON_PREFIX)).toBe(true);
    }
    expect(new Set(Object.values(AGING_RESOLVED_REASON)).size).toBe(3);
  });

  it("aggregates aged counts across the three lanes", async () => {
    m.attentionUpdateMany
      .mockResolvedValueOnce({ count: 5 }) // silent
      .mockResolvedValueOnce({ count: 3 }) // queue
      .mockResolvedValueOnce({ count: 2 }); // null tier
    const result = await sweepAttentionAging(NOW);
    expect(result.resolvedAged).toBe(10);
    expect(result.resolvedActed).toBe(0);
  });
});
