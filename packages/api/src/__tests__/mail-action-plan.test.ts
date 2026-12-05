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
}));

vi.mock("../db.js", () => {
  const prisma = {
    $queryRaw: m.queryRaw,
    linkedInboxAccount: { findFirst: m.linkedFindFirst },
    mailActionPlan: {
      create: m.planCreate,
      deleteMany: m.planDeleteMany,
      findMany: m.planFindMany,
    },
    emailMessage: { groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []) },
  };
  return { prisma, db: prisma };
});

const { createPlan, MAX_OPEN_PLANS, planIdsHash, resolveSelector, MAX_PLAN_IDS } = await import(
  "../mail/mail-action-plan.js"
);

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

  it("matches a company domain exactly, as a bound value, never as a LIKE pattern", async () => {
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
