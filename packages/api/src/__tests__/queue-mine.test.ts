/** What Home reads to find the user's own matters in QUEUE (judge/queue-mine.ts). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as unknown[],
  cautioned: new Set<string>(),
  answered: new Set<string>(),
  asked: [] as string[],
}));
vi.mock("../mail/mail-caution.js", () => ({
  cautionedAmong: async (_userId: string, mails: { id: string }[]) => {
    h.asked.push(...mails.map(({ id }) => id));
    return h.cautioned;
  },
}));
vi.mock("../db.js", () => ({ prisma: { $queryRaw: async () => h.rows } }));

const { queueMineMails, queueMineWhy } = await import("../judge/queue-mine.js");
const { FACTS_VERSION } = await import("../judge/v3/facts-schema.js");

/** Answers both reads: which mails there are (key, version), and the mails. */
const row = (id: string, over: Record<string, unknown> = {}) => ({
  key: id,
  version: "1:1",
  id,
  subject: "Visit",
  from: "Someone <someone@example.com>",
  receivedAt: new Date("2026-12-30T00:00:00Z"),
  threadId: `t-${id}`,
  linkedInboxAccountId: null,
  dmarcPass: true,
  head: "Which date suits you?",
  factsVersion: FACTS_VERSION,
  factsSource: "llm",
  facts: {
    asks: [{ kind: "reply", object: "date", due: null, evidence: "Which date suits you?" }],
    addressedTo: "me_direct",
    threadTurn: "mine_to_reply",
    event: null,
    transaction: null,
    risk: [],
    kind: "work_thread",
    ambiguous: false,
  },
  certainFields: null,
  signals: null,
  relationship: null,
  ...over,
});
const read = async () =>
  (
    await queueMineMails(
      "user-1",
      new Date("2026-12-31T00:00:00Z"),
      { kind: "all" },
      async () => h.answered,
    )
  ).map(({ id }) => id);

beforeEach(() => {
  h.rows = [
    row("m1"),
    row("m2", { facts: { asks: "broken" } }),
    row("m3"),
    row("m4", { factsVersion: FACTS_VERSION + 1 }),
    row("m5", { signals: { spam: true } }),
  ];
  h.cautioned = new Set();
  h.answered = new Set();
  h.asked = [];
});

describe("queueMineMails", () => {
  it("takes mail whose stored facts are readable and pass the rule", async () => {
    expect(await read()).toEqual(["m1", "m3"]);
    // Only what passes is checked for a caution.
    expect(h.asked).toEqual(["m1", "m3"]);
  });

  it("leaves out mail with a caution and mail answered elsewhere", async () => {
    h.cautioned = new Set(["m1"]);
    expect(await read()).toEqual(["m3"]);
    h.answered = new Set(["m3"]);
    expect(await read()).toEqual([]);
  });

  it("says why in the reader's language", () => {
    expect(queueMineWhy("answer", "ko")).toContain("답");
    expect(queueMineWhy("decide", "zh")).toContain("决定");
    expect(queueMineWhy("act", "fr")).toMatch(/lose something/);
  });
});
