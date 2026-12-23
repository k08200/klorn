/**
 * A newer draft closes the waiting one it replaces, so an old text can never be
 * approved and sent as a second mail. Runs persistSendProposals over a small
 * in-memory PendingAction table that applies each where clause, so the claim on
 * status PENDING is exercised and not only asserted.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  id: string;
  userId: string;
  conversationId: string;
  toolName: string;
  toolArgs: unknown;
  status: string;
  result: string | null;
  rejectionReason: string | null;
}
type Where = Record<string, unknown>;

let rows: Row[] = [];
let beforeCommit: () => void = () => {};
const bulkResolve = vi.fn(async (_ids: string[], _status: string) => {});
const recordFeedback = vi.fn();
const learnFromRejection = vi.fn();

const matches = (row: Row, where: Where) =>
  Object.entries(where).every(([key, want]) => {
    const have = row[key as keyof Row];
    if (want && typeof want === "object") return (want as { in: unknown[] }).in.includes(have);
    return have === want;
  });

vi.mock("../db.js", () => {
  const prisma = {
    message: { create: (a: unknown) => () => a },
    pendingAction: {
      findMany: async ({ where }: { where: Where }) =>
        rows.filter((row) => matches(row, where)).map((row) => ({ ...row })),
      create:
        ({ data }: { data: Partial<Row> }) =>
        () => {
          const row = {
            status: "PENDING",
            result: null,
            rejectionReason: null,
            ...data,
            id: `new-${rows.length}`,
          } as Row;
          rows.push(row);
          return row;
        },
      updateMany:
        ({ where, data }: { where: Where; data: Partial<Row> }) =>
        () => {
          const hit = rows.filter((row) => matches(row, where));
          for (const row of hit) Object.assign(row, data);
          return { count: hit.length };
        },
    },
    $transaction: async (ops: Array<() => unknown>) => {
      beforeCommit();
      return ops.map((op) => op());
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForPendingAction: async () => {},
  bulkResolveAttentionForPendingActions: bulkResolve,
}));
vi.mock("../learning/feedback.js", () => ({ recordFeedback }));
vi.mock("../learning/pattern-learner.js", () => ({ learnFromRejection }));

const { persistSendProposals } = await import("../agentcore/chat-mail-send.js");
const { SUPERSEDED_RESULT, supersededIds } = await import("../agentcore/superseded-proposal.js");

const reply = { to: "kim@acme.com", subject: "Re: Hi", body: "old", in_reply_to_email_id: "m1" };
const waiting = (over: Partial<Row> = {}): Row => ({
  id: "old",
  userId: "u1",
  conversationId: "c1",
  toolName: "send_email",
  toolArgs: reply,
  status: "PENDING",
  result: null,
  rejectionReason: null,
  ...over,
});
const propose = (...args: Array<typeof reply | Omit<typeof reply, "in_reply_to_email_id">>) =>
  persistSendProposals({
    userId: "u1",
    conversationId: "c1",
    proposals: args.map((toolArgs) => ({
      toolName: "send_email" as const,
      toolArgs,
      description: "d",
    })),
  });
const old = () => rows.find((row) => row.id === "old");

beforeEach(() => {
  vi.clearAllMocks();
  rows = [];
  beforeCommit = () => {};
});

describe("a newer draft of the same mail", () => {
  it("closes the waiting one and takes it off Approvals", async () => {
    rows = [waiting()];
    const ids = await propose({ ...reply, body: "new" });
    expect(old()).toMatchObject({ status: "REJECTED", result: SUPERSEDED_RESULT });
    expect(rows.filter((row) => row.status === "PENDING").map((row) => row.id)).toEqual(ids);
    expect(bulkResolve).toHaveBeenCalledWith(["old"], "REJECTED");
  });

  it("is no rejection: no reason, no feedback, nothing learned", async () => {
    rows = [waiting()];
    await propose({ ...reply, body: "new" });
    expect(old()?.rejectionReason).toBeNull();
    expect(recordFeedback).not.toHaveBeenCalled();
    expect(learnFromRejection).not.toHaveBeenCalled();
  });

  it.each(["EXECUTED", "FAILED", "REJECTED"])("never closes one already %s", async (status) => {
    rows = [waiting({ status, result: "kept" })];
    await propose({ ...reply, body: "new" });
    expect(old()).toMatchObject({ status, result: "kept" });
    expect(bulkResolve).not.toHaveBeenCalled();
  });

  it("never closes one an approval claims between the read and the write", async () => {
    rows = [waiting()];
    beforeCommit = () => Object.assign(old() as Row, { status: "EXECUTED" });
    await propose({ ...reply, body: "new" });
    expect(old()).toMatchObject({ status: "EXECUTED", result: null });
    expect(bulkResolve).toHaveBeenCalledWith([], "REJECTED");
  });

  it("leaves another user's, another conversation's and another tool's rows alone", async () => {
    rows = [
      waiting({ id: "a", userId: "u2" }),
      waiting({ id: "b", conversationId: "c2" }),
      waiting({ id: "c", toolName: "create_event" }),
    ];
    await propose({ ...reply, body: "new" });
    expect(rows.slice(0, 3).map((row) => row.status)).toEqual(["PENDING", "PENDING", "PENDING"]);
  });

  it("keeps two mails prepared in the same turn", async () => {
    const ids = await propose(reply, { ...reply, body: "second" });
    expect(ids).toHaveLength(2);
    expect(rows.map((row) => row.status)).toEqual(["PENDING", "PENDING"]);
  });
});

describe("supersededIds", () => {
  const { in_reply_to_email_id: _omit, ...fresh } = reply;
  const hit = (next: unknown, prev: unknown) =>
    supersededIds(next, [{ id: "x", toolArgs: prev }]).length === 1;

  it("matches recipients in any order or case, and older rows stored as text", () => {
    expect(hit({ ...reply, to: "a@x.com, B@y.com" }, { ...reply, to: "b@y.com,A@x.com" })).toBe(
      true,
    );
    expect(hit(reply, JSON.stringify(reply))).toBe(true);
  });

  it("matches a reply by the mail it answers, whatever the subject", () => {
    expect(hit({ ...reply, subject: "Re: Hello" }, reply)).toBe(true);
    expect(hit({ ...reply, in_reply_to_email_id: "m2" }, reply)).toBe(false);
    expect(hit(fresh, reply)).toBe(false);
  });

  it("matches a new mail only on the same subject", () => {
    expect(hit(fresh, { ...fresh, body: "other" })).toBe(true);
    expect(hit(fresh, { ...fresh, subject: "Another topic" })).toBe(false);
  });

  it("matches nothing for another recipient or an unreadable row", () => {
    expect(hit({ ...reply, to: "lee@acme.com" }, reply)).toBe(false);
    expect(hit(reply, "{broken")).toBe(false);
    expect(hit({}, {})).toBe(false);
  });
});
