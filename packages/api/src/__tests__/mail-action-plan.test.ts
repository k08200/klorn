/**
 * docs/design/mail-cleanup-actions.md (PR2, design §3): the plan selector.
 *   - at least one narrowing filter (an account alone is not one);
 *   - a public mailbox domain is refused; a domain filter is exact;
 *   - starred mail is excluded unless asked for; never more than 1000;
 *   - only the caller's mail, every value a bound parameter (no text in the SQL);
 *   - a plan pins its ids: the hash is of the action and the sorted ids.
 */

import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  queryRaw: vi.fn(async () => [] as Array<{ id: string }>),
  linkedFindFirst: vi.fn(async () => null as unknown),
  planCreate: vi.fn(async () => ({ id: "plan-new" })),
  planDeleteMany: vi.fn(async () => ({ count: 0 })),
  planFindMany: vi.fn(async () => [] as Array<{ id: string }>),
  planFindFirst: vi.fn(async () => null as unknown),
  planUpdateMany: vi.fn(async () => ({ count: 1 })),
}));

vi.mock("../db.js", () => {
  const prisma = {
    $queryRaw: m.queryRaw,
    linkedInboxAccount: { findFirst: m.linkedFindFirst },
    mailActionPlan: {
      create: m.planCreate,
      deleteMany: m.planDeleteMany,
      findMany: m.planFindMany,
      findFirst: m.planFindFirst,
      updateMany: m.planUpdateMany,
    },
    emailMessage: { groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []) },
  };
  return { prisma, db: prisma };
});

const {
  consumePlan,
  createPlan,
  MAX_OPEN_PLANS,
  planIdsHash,
  resolveSelector,
  MAX_PLAN_IDS,
  takePlan,
} = await import("../mail/mail-action-plan.js");

/** The SQL text and bound values of the one query the selector ran. */
function ranQuery(): { text: string; values: unknown[] } {
  const sql = m.queryRaw.mock.calls[0]?.[0] as unknown as Prisma.Sql;
  return { text: sql.sql, values: sql.values };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.queryRaw.mockResolvedValue([{ id: "e1" }, { id: "e2" }]);
});

describe("resolveSelector", () => {
  it("refuses a selector with nothing that narrows it, an account included", async () => {
    expect(await resolveSelector("u1", {}, "archive")).toEqual({
      ok: false,
      refused: "NOT_NARROWED",
    });
    expect(
      await resolveSelector("u1", { account: "primary", includeStarred: true }, "trash"),
    ).toEqual({
      ok: false,
      refused: "NOT_NARROWED",
    });
    expect(m.queryRaw).not.toHaveBeenCalled();
  });

  it.each([
    "gmail.com",
    "NAVER.com",
    "@qq.com",
  ])("refuses the public mailbox domain %s", async (fromDomain) => {
    expect(await resolveSelector("u1", { fromDomain }, "trash")).toEqual({
      ok: false,
      refused: "PUBLIC_DOMAIN",
    });
  });

  it("matches a company domain's subdomains, on a label boundary", async () => {
    await resolveSelector("u1", { fromDomain: "nextdoor.com" }, "trash");
    const { text, values } = ranQuery();
    expect(text).toMatch(/OR right\(/);
    expect(values).toContain("nextdoor.com");
    expect(values).toContain(".nextdoor.com");
    expect(values).toContain(".nextdoor.com".length);
  });

  it.each([
    "co.kr",
    "vercel.app",
  ])("matches the shared domain %s only exactly", async (fromDomain) => {
    await resolveSelector("u1", { fromDomain }, "trash");
    const { text, values } = ranQuery();
    expect(text).not.toMatch(/right\(/);
    expect(values).not.toContain(`.${fromDomain}`);
  });

  it("leaves subdomains out for a sender block (exactDomain)", async () => {
    await resolveSelector("u1", { fromDomain: "nextdoor.com" }, "spam", new Date(), {
      exactDomain: true,
    });
    const { text, values } = ranQuery();
    expect(text).not.toMatch(/right\(/);
    expect(values).not.toContain(".nextdoor.com");
  });

  it("matches a company domain as a bound value, never as a LIKE pattern", async () => {
    const out = await resolveSelector("u1", { fromDomain: "LinkedIn.com" }, "trash");
    expect(out).toEqual({ ok: true, ids: ["e1", "e2"] });
    const { text, values } = ranQuery();
    expect(text).toContain(`split_part(e."fromAddress", '@', 2)`);
    expect(text).not.toMatch(/LIKE/i);
    expect(values).toContain("linkedin.com");
    expect(values).toContain("u1");
  });

  it("excludes starred mail by default and never acts on spam-lane mail (except not spam)", async () => {
    await resolveSelector("u1", { lanes: ["INFO", "SILENT"] }, "archive");
    expect(ranQuery().text).toContain(`e."isStarred" = false`);
    expect(ranQuery().text).toContain(`NOT ('SPAM' = ANY(e."labels"))`);
    m.queryRaw.mockClear();
    await resolveSelector("u1", { promotional: true, includeStarred: true }, "not_spam");
    expect(ranQuery().text).not.toContain(`isStarred`);
    expect(ranQuery().text).toContain(`AND 'SPAM' = ANY(e."labels")`);
  });

  it("joins the lanes as ONE OR'ed condition", async () => {
    await resolveSelector("u1", { lanes: ["INFO", "SILENT"] }, "archive");
    const { text, values } = ranQuery();
    expect(text).toContain(`LEFT JOIN "AttentionItem" a`);
    expect(text).toMatch(/a\."tier" IN \((?:\?|\$\d+)\) OR a\."tier" IN \((?:\?|\$\d+)\)/);
    expect(values).toEqual(expect.arrayContaining(["INFO", "SILENT"]));
  });

  it("refuses more than 1000 matches", async () => {
    m.queryRaw.mockResolvedValueOnce(
      Array.from({ length: MAX_PLAN_IDS + 1 }, (_, i) => ({ id: `e${i}` })),
    );
    expect(await resolveSelector("u1", { olderThanDays: 30 }, "archive")).toEqual({
      ok: false,
      refused: "TOO_MANY",
      matched: MAX_PLAN_IDS + 1,
    });
  });

  it("scopes to one of the caller's accounts; another user's account matches nothing", async () => {
    m.linkedFindFirst.mockResolvedValueOnce(null);
    expect(await resolveSelector("u1", { olderThanDays: 7, account: "theirs" }, "trash")).toEqual({
      ok: false,
      refused: "UNKNOWN_ACCOUNT",
    });
    expect(m.linkedFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "theirs", userId: "u1" } }),
    );
    expect(m.queryRaw).not.toHaveBeenCalled();
  });

  it("refuses an unparseable sender or date", async () => {
    expect((await resolveSelector("u1", { from: "not an address" }, "trash")).ok).toBe(false);
    expect((await resolveSelector("u1", { receivedAfter: "yesterday" }, "trash")).ok).toBe(false);
  });
});

describe("planIdsHash", () => {
  it("pins the action and the set of ids, whatever their order", () => {
    expect(planIdsHash("archive", ["b", "a"])).toBe(planIdsHash("archive", ["a", "b"]));
    expect(planIdsHash("archive", ["a", "b"])).not.toBe(planIdsHash("trash", ["a", "b"]));
    expect(planIdsHash("archive", ["a"])).not.toBe(planIdsHash("archive", ["a", "b"]));
    expect(planIdsHash("archive", ["a"])).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("createPlan", () => {
  it("drops the caller's expired unused plans and keeps at most MAX_OPEN_PLANS open", async () => {
    const now = new Date("2026-11-28T12:00:00Z");
    m.planFindMany.mockResolvedValueOnce([{ id: "old-1" }, { id: "old-2" }]);
    const plan = await createPlan({
      userId: "u1",
      action: "archive",
      source: "UI",
      selector: { lanes: ["INFO"] },
      ids: ["e1"],
      now,
    });
    expect(plan.planId).toBe("plan-new");
    expect(m.planDeleteMany).toHaveBeenNthCalledWith(1, {
      where: { userId: "u1", consumedAt: null, expiresAt: { lt: now } },
    });
    expect(m.planFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "u1", consumedAt: null },
        skip: MAX_OPEN_PLANS - 1,
      }),
    );
    expect(m.planDeleteMany).toHaveBeenNthCalledWith(2, {
      where: { userId: "u1", id: { in: ["old-1", "old-2"] } },
    });
  });
});

describe("takePlan / consumePlan (PR6: chat plans)", () => {
  const HASH = "c".repeat(64);
  const NOW = new Date("2026-12-08T00:00:00Z");
  const row = (over: Record<string, unknown> = {}) => ({
    action: "archive",
    emailIds: ["e1"],
    idsHash: HASH,
    expiresAt: new Date(NOW.getTime() + 60_000),
    consumedAt: null,
    cancelledAt: null,
    source: "CHAT",
    selector: {},
    ...over,
  });

  it("looks the plan up by the caller: another user's is NOT_FOUND, nothing consumed", async () => {
    m.planFindFirst.mockResolvedValueOnce(null);
    expect(await takePlan("u1", "p1", HASH, () => true, NOW)).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(m.planFindFirst.mock.calls[0]?.[0]).toMatchObject({ where: { id: "p1", userId: "u1" } });
    expect(m.planUpdateMany).not.toHaveBeenCalled();
  });

  it("one `accept` refuses is NOT_FOUND and stays unconsumed", async () => {
    m.planFindFirst.mockResolvedValueOnce(row());
    expect(await takePlan("u1", "p1", HASH, () => false, NOW)).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(m.planUpdateMany).not.toHaveBeenCalled();
  });

  it.each([
    [{ cancelledAt: NOW }, "PLAN_CANCELLED"],
    [{ consumedAt: NOW }, "PLAN_USED"],
    [{ expiresAt: NOW }, "PLAN_EXPIRED"],
    [{ idsHash: "d".repeat(64) }, "PLAN_MISMATCH"],
  ] as const)("%j → %s, nothing consumed", async (over, code) => {
    m.planFindFirst.mockResolvedValueOnce(row(over));
    expect(await takePlan("u1", "p1", HASH, () => true, NOW)).toEqual({ ok: false, code });
    expect(m.planUpdateMany).not.toHaveBeenCalled();
  });

  it("single use: the consume is one guarded update; losing the race is PLAN_USED", async () => {
    m.planFindFirst.mockResolvedValueOnce(row());
    m.planUpdateMany.mockResolvedValueOnce({ count: 0 });
    expect(await takePlan("u1", "p1", HASH, () => true, NOW)).toEqual({
      ok: false,
      code: "PLAN_USED",
    });
    expect(m.planUpdateMany.mock.calls[0]?.[0]).toEqual({
      where: {
        id: "p1",
        userId: "u1",
        consumedAt: null,
        cancelledAt: null,
        expiresAt: { gt: NOW },
      },
      data: { consumedAt: NOW },
    });
  });

  it("hands the accept predicate the plan's kind and source", async () => {
    m.planFindFirst.mockResolvedValueOnce(row({ action: "block", source: "TELEGRAM" }));
    const accept = vi.fn(() => true);
    const out = await takePlan("u1", "p1", HASH, accept, NOW);
    expect(accept).toHaveBeenCalledWith({ kind: "block", source: "TELEGRAM" });
    expect(out).toMatchObject({ ok: true, kind: "block", source: "TELEGRAM", ids: ["e1"] });
  });

  it("consumePlan never runs a chat block or unsubscribe plan as a mail action", async () => {
    for (const action of ["block", "unsubscribe"]) {
      m.planFindFirst.mockResolvedValueOnce(row({ action }));
      expect(await consumePlan("u1", "p1", HASH, () => true, NOW)).toEqual({
        ok: false,
        code: "NOT_FOUND",
      });
    }
    expect(m.planUpdateMany).not.toHaveBeenCalled();
  });

  it("consumePlan passes the source to canRun", async () => {
    m.planFindFirst.mockResolvedValueOnce(row({ source: "CHAT" }));
    const canRun = vi.fn(() => false);
    await consumePlan("u1", "p1", HASH, canRun, NOW);
    expect(canRun).toHaveBeenCalledWith("archive", "CHAT");
  });
});
