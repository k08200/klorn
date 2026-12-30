/** What Home reads to find the user's own matters in QUEUE (judge/queue-mine.ts). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  lane: vi.fn(async (_query: Record<string, unknown>) => ["m1", "m2", "m3", "m4", "m5"]),
  settled: [] as string[],
  cautioned: new Set<string>(),
  superseded: new Set<string>(),
  facts: vi.fn(),
  read: [] as unknown[][],
}));
vi.mock("../judge/email-lanes.js", () => ({ newestEmailIdsInLane: h.lane }));
vi.mock("../mail/mail-caution.js", () => ({ cautionedAmong: async () => h.cautioned }));
vi.mock("../db.js", () => ({
  prisma: {
    attentionFacts: { findMany: h.facts },
    attentionItem: { findMany: async () => h.settled.map((sourceId) => ({ sourceId })) },
    $queryRaw: async (sql: { values: unknown[] }) => {
      h.read.push(sql.values);
      return sql.values
        .filter((v): v is string => typeof v === "string" && /^m\d$/.test(v))
        .map((id) => ({
          id,
          subject: "Visit",
          from: "Someone <someone@example.com>",
          receivedAt: new Date("2026-12-30T00:00:00Z"),
          threadId: `t-${id}`,
          linkedInboxAccountId: null,
          dmarcPass: id === "m5" ? false : true,
          head: "Which date suits you?",
          superseded: h.superseded.has(id),
        }));
    },
  },
}));

const { queueMineMails, queueMineWhy } = await import("../judge/queue-mine.js");
const { FACTS_VERSION } = await import("../judge/v3/facts-schema.js");

const row = (sourceId: string, asks: unknown[]) => ({
  sourceId,
  factsVersion: FACTS_VERSION,
  factsSource: "llm",
  facts: {
    asks,
    addressedTo: "me_direct",
    threadTurn: "mine_to_reply",
    event: null,
    transaction: null,
    risk: [],
    kind: "work_thread",
    ambiguous: false,
  },
  certainFields: [],
  signals: null,
  relationship: null,
});
const question = { kind: "reply", object: "date", due: null, evidence: "Which date suits you?" };
const now = new Date("2026-12-31T00:00:00Z");
const ids = async () => (await queueMineMails("user-1", now, { kind: "all" })).map((m) => m.id);

beforeEach(() => {
  h.settled = [];
  h.cautioned = new Set();
  h.superseded = new Set();
  h.read.length = 0;
  h.facts.mockResolvedValue([
    row("m1", [question]),
    row("m2", []),
    row("m3", [question]),
    row("m5", [question]),
  ]);
});

describe("queueMineMails", () => {
  it("takes mail with stored facts that pass the rule; no facts means no", async () => {
    // m2 asks nothing, m4 has no facts, m5 failed its sender check.
    expect(await ids()).toEqual(["m1", "m3"]);
    expect(h.read[0]).not.toContain("m2");
    expect(h.lane.mock.calls[0][0]).toMatchObject({
      userId: "user-1",
      lane: "QUEUE",
      hideHandled: true,
      hideAgedOut: true,
      receivedSince: new Date("2026-12-24T00:00:00Z"),
    });
  });

  it("leaves out mail with a caution, settled mail, and mail a later one speaks for", async () => {
    h.cautioned = new Set(["m1"]);
    expect(await ids()).toEqual(["m3"]);
    h.cautioned = new Set();
    h.settled = ["m3"];
    expect(await ids()).toEqual(["m1"]);
    h.settled = [];
    h.superseded = new Set(["m1"]);
    expect(await ids()).toEqual(["m3"]);
  });

  it("says why in the reader's language", () => {
    expect(queueMineWhy("answer", "ko")).toContain("답");
    expect(queueMineWhy("decide", "zh")).toContain("决定");
    expect(queueMineWhy("act", "fr")).toMatch(/lose something/);
  });
});
