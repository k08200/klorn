/**
 * DUE_HORIZON's deadline sources (judge/v3/due-source.ts): v3Due first, then
 * the mail's earliest ask, then an open commitment the user owes in the same
 * thread AND account; QUEUE / PUSH only for the fallbacks; stored text read
 * leniently and never guessed. The loader is fail-soft and user-scoped.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  automationConfig: { findUnique: vi.fn() },
  attentionFacts: { findMany: vi.fn() },
  emailMessage: { findMany: vi.fn() },
  commitment: { findMany: vi.fn() },
}));
vi.mock("../db.js", () => ({ prisma: db }));
const captureDbFailure = vi.hoisted(() => vi.fn());
vi.mock("../report-db-failure.js", () => ({ captureDbFailure, logDbFailure: vi.fn() }));

import {
  DUE_HORIZON_FLAG,
  dueInputsFor,
  earliestAskDue,
  earliestCommitmentDueByThread,
  isDueHorizonOpenTo,
  NO_DUE_INPUTS,
  resolveDue,
  usableDueString,
} from "../judge/v3/due-source.js";

const at = (s: string) => new Date(s);

describe("resolveDue — first source wins", () => {
  const decision = { at: at("2026-12-18T09:00:00Z"), evidence: "by Friday" };
  const ask = { at: at("2026-12-17T09:00:00Z"), evidence: "tomorrow 6pm" };
  const commitment = { at: at("2026-12-16T09:00:00Z"), evidence: "I'll send it" };

  it("the v3 decision's due beats an earlier ask or commitment", () => {
    expect(resolveDue(decision, "QUEUE", { ask, commitment })).toEqual({
      ...decision,
      source: "decision",
    });
  });
  it("then the ask, then the commitment", () => {
    expect(resolveDue(null, "QUEUE", { ask, commitment })?.source).toBe("ask");
    expect(resolveDue(null, "PUSH", { ask: null, commitment })?.source).toBe("commitment");
    expect(resolveDue(null, "QUEUE", NO_DUE_INPUTS)).toBeNull();
  });
  it("unjudged mail (no tier) and the retired AUTO read as QUEUE", () => {
    expect(resolveDue(null, null, { ask, commitment: null })?.source).toBe("ask");
    expect(resolveDue(null, "AUTO", { ask, commitment: null })?.source).toBe("ask");
  });
  it("INFO / SILENT / MEETING mail takes no fallback deadline, but keeps a decided one", () => {
    for (const tier of ["INFO", "SILENT", "MEETING"]) {
      expect(resolveDue(null, tier, { ask, commitment })).toBeNull();
      expect(resolveDue(decision, tier, NO_DUE_INPUTS)?.source).toBe("decision");
    }
  });
});

describe("earliestAskDue", () => {
  it("takes the earliest usable due, with that ask's quote", () => {
    const facts = {
      asks: [
        { kind: "reply", object: "a", due: "2026-12-20T09:00:00+09:00", evidence: "Sunday" },
        { kind: "pay", object: "b", due: "2026-12-17T18:00:00+09:00", evidence: " by\ttomorrow " },
        { kind: "review", object: "c", due: null, evidence: "whenever" },
      ],
    };
    expect(earliestAskDue(facts)).toEqual({
      at: at("2026-12-17T09:00:00Z"),
      evidence: "by tomorrow",
    });
  });
  it("compares instants, not strings (offsets differ)", () => {
    const facts = {
      asks: [
        { due: "2026-12-17T08:00:00+09:00", evidence: "Seoul 8am" }, // 23:00Z the day before
        { due: "2026-12-16T22:00:00Z", evidence: "22Z" },
      ],
    };
    expect(earliestAskDue(facts)?.evidence).toBe("22Z");
  });
  it("keeps the first ask on a tie, and null evidence when the quote is empty", () => {
    const facts = {
      asks: [
        { due: "2026-12-17T09:00:00Z", evidence: "" },
        { due: "2026-12-17T18:00:00+09:00", evidence: "same instant" },
      ],
    };
    expect(earliestAskDue(facts)).toEqual({ at: at("2026-12-17T09:00:00Z"), evidence: null });
  });
  it("skips what it cannot read and never throws", () => {
    for (const facts of [
      null,
      "x",
      [],
      { asks: "nope" },
      { asks: [null, 3, "s", { due: 5 }] },
      { asks: [{ due: "2026-12-17" }] }, // no time
      { asks: [{ due: "2026-12-17T09:00:00" }] }, // floating, no offset
      { asks: [{ due: "2026-02-30T09:00:00Z" }] }, // no such day
      { asks: [{ due: "0000-01-01T00:00:00Z" }] }, // Postgres has no year 0
      { asks: [{ due: "2026-12-17T09:00:00+15:00" }] }, // no such offset
    ]) {
      expect(earliestAskDue(facts)).toBeNull();
    }
  });
  it("caps and cleans the attacker-authored quote", () => {
    const long = `a‮b${"x".repeat(400)}`;
    const got = earliestAskDue({ asks: [{ due: "2026-12-17T09:00:00Z", evidence: long }] });
    expect(got?.evidence?.startsWith("ab")).toBe(true);
    expect([...(got?.evidence ?? "")].length).toBe(300);
  });
  it("usableDueString is the write side's check minus year 0", () => {
    expect(usableDueString("2028-02-29T00:00:00Z")).toBe(true);
    expect(usableDueString("2027-02-29T00:00:00Z")).toBe(false);
    expect(usableDueString("0000-03-01T00:00:00Z")).toBe(false);
    expect(usableDueString(undefined)).toBe(false);
  });
});

describe("earliestCommitmentDueByThread", () => {
  const row = (over: Record<string, unknown>) => ({
    threadId: "t1",
    dueAt: at("2026-12-20T00:00:00Z"),
    evidenceText: "I'll send the deck",
    dueText: "Friday",
    sourceId: "m1",
    ...over,
  });
  it("keys by account and thread: one thread id in two accounts stays apart", () => {
    const got = earliestCommitmentDueByThread(
      [row({ sourceId: "m1" }), row({ sourceId: "m2", dueAt: at("2026-12-17T00:00:00Z") })],
      new Map([
        ["m1", null],
        ["m2", "acct-b"],
      ]),
    );
    expect(got.get(":t1")?.at).toEqual(at("2026-12-20T00:00:00Z"));
    expect(got.get("acct-b:t1")?.at).toEqual(at("2026-12-17T00:00:00Z"));
  });
  it("keeps the earliest per thread, falls back to dueText for the quote", () => {
    const got = earliestCommitmentDueByThread(
      [row({}), row({ dueAt: at("2026-12-18T00:00:00Z"), evidenceText: null })],
      new Map([["m1", null]]),
    );
    expect(got.get(":t1")).toEqual({ at: at("2026-12-18T00:00:00Z"), evidence: "Friday" });
  });
  it("drops rows with no thread, no due, or a source mail it cannot see", () => {
    const got = earliestCommitmentDueByThread(
      [row({ threadId: null }), row({ dueAt: null }), row({ sourceId: "gone" })],
      new Map([["m1", null]]),
    );
    expect(got.size).toBe(0);
  });
});

describe("dueInputsFor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.automationConfig.findUnique.mockResolvedValue({ timezone: "America/New_York" });
    db.attentionFacts.findMany.mockResolvedValue([
      { sourceId: "e1", facts: { asks: [{ due: "2026-12-17T09:00:00Z", evidence: "tomorrow" }] } },
    ]);
    db.emailMessage.findMany.mockImplementation(
      async (args: { where: { id: { in: string[] } } }) =>
        args.where.id.in.includes("e1")
          ? [
              { id: "e1", threadId: "t1", linkedInboxAccountId: null },
              { id: "e2", threadId: "t2", linkedInboxAccountId: "acct-b" },
              { id: "e3", threadId: null, linkedInboxAccountId: null },
            ]
          : [
              { id: "src-a", linkedInboxAccountId: null },
              { id: "src-b", linkedInboxAccountId: "acct-c" },
            ],
    );
    db.commitment.findMany.mockResolvedValue([
      {
        threadId: "t2",
        dueAt: at("2026-12-19T00:00:00Z"),
        evidenceText: "wrong account",
        dueText: null,
        sourceId: "src-b",
      },
      {
        threadId: "t2",
        dueAt: at("2026-12-21T00:00:00Z"),
        evidenceText: null,
        dueText: null,
        sourceId: "src-a",
      },
    ]);
  });

  it("reads every source scoped to the user, and the user's zone", async () => {
    const got = await dueInputsFor("u1", ["e1", "e2", "e3", "e1"]);
    expect(got.timeZone).toBe("America/New_York");
    expect(got.byEmail.get("e1")).toEqual({
      ask: { at: at("2026-12-17T09:00:00Z"), evidence: "tomorrow" },
      commitment: null,
    });
    // t2's commitments come from mail in other accounts than e2's (acct-b): none match.
    expect(got.byEmail.get("e2")).toEqual({ ask: null, commitment: null });
    expect(got.byEmail.get("e3")).toEqual({ ask: null, commitment: null });
    for (const call of [
      db.attentionFacts.findMany,
      db.emailMessage.findMany,
      db.commitment.findMany,
    ]) {
      for (const [args] of call.mock.calls) expect(args.where.userId).toBe("u1");
    }
    const commitmentWhere = db.commitment.findMany.mock.calls[0][0].where;
    expect(commitmentWhere).toMatchObject({
      status: "OPEN",
      sourceType: "EMAIL",
      owner: { in: ["USER", "TEAM", "UNKNOWN"] },
      threadId: { in: ["t1", "t2"] },
    });
    // Asked once per id.
    expect(db.attentionFacts.findMany.mock.calls[0][0].where.sourceId.in).toEqual([
      "e1",
      "e2",
      "e3",
    ]);
  });

  it("matches a commitment whose source mail is in the same account", async () => {
    db.emailMessage.findMany.mockImplementation(
      async (args: { where: { id: { in: string[] } } }) =>
        args.where.id.in.includes("e2")
          ? [{ id: "e2", threadId: "t2", linkedInboxAccountId: "acct-c" }]
          : [{ id: "src-b", linkedInboxAccountId: "acct-c" }],
    );
    db.attentionFacts.findMany.mockResolvedValue([]);
    const got = await dueInputsFor("u1", ["e2"]);
    expect(got.byEmail.get("e2")?.commitment).toEqual({
      at: at("2026-12-19T00:00:00Z"),
      evidence: "wrong account",
    });
  });

  it("an unset or invalid zone reads as Asia/Seoul", async () => {
    db.automationConfig.findUnique.mockResolvedValue(null);
    expect((await dueInputsFor("u1", ["e1"])).timeZone).toBe("Asia/Seoul");
    db.automationConfig.findUnique.mockResolvedValue({ timezone: "Not/AZone" });
    expect((await dueInputsFor("u1", ["e1"])).timeZone).toBe("Asia/Seoul");
  });

  it("no ids: no queries", async () => {
    expect((await dueInputsFor("u1", [])).byEmail.size).toBe(0);
    expect(db.attentionFacts.findMany).not.toHaveBeenCalled();
  });

  it("a failed read shows no deadline and is reported, never thrown", async () => {
    db.attentionFacts.findMany.mockRejectedValue(new Error("db down"));
    const got = await dueInputsFor("u1", ["e1"]);
    expect(got.byEmail.size).toBe(0);
    expect(got.timeZone).toBe("Asia/Seoul");
    expect(captureDbFailure).toHaveBeenCalledOnce();
  });
});

describe("DUE_HORIZON flag", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env = { ...saved };
    delete process.env[DUE_HORIZON_FLAG];
    delete process.env.ROLLOUT_COHORT_USER_IDS;
  });
  it("is off by default, on for true, cohort-only for cohort", () => {
    expect(isDueHorizonOpenTo("u1")).toBe(false);
    process.env[DUE_HORIZON_FLAG] = "true";
    expect(isDueHorizonOpenTo("u1")).toBe(true);
    process.env[DUE_HORIZON_FLAG] = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "u2";
    expect(isDueHorizonOpenTo("u1")).toBe(false);
    expect(isDueHorizonOpenTo("u2")).toBe(true);
    process.env[DUE_HORIZON_FLAG] = "false";
    expect(isDueHorizonOpenTo("u2")).toBe(false);
  });
});
