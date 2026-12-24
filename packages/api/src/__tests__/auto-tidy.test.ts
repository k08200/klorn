/**
 * The auto-tidy shadow sweep (mail/auto-tidy.ts): who it reaches, what it reads
 * and what it records. It must never move a mail. Prisma is faked; the queries
 * run against Postgres in auto-tidy-pg.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => {
  const many = () => vi.fn(async (_args?: unknown): Promise<unknown[]> => []);
  return {
    automationConfig: { findMany: many() },
    emailMessage: { findMany: many() },
    attentionItem: { findMany: many() },
    emailRule: { findMany: many() },
    learnedRule: { findMany: many() },
    sentMessage: { findMany: many() },
    contactAutonomyGrant: { findMany: many() },
    emailAttachment: { findMany: many() },
    attentionFacts: { findMany: many() },
    mailTidyShadow: {
      findMany: many(),
      count: vi.fn(async () => 0),
      createMany: vi.fn(async (_args: { data: Record<string, unknown>[] }) => ({ count: 0 })),
    },
  };
});
const captureError = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: db, db }));
vi.mock("../sentry.js", () => ({ captureError }));

import { DAILY_MOVE_CAP, shadowUser, sweepAutoTidyShadow } from "../mail/auto-tidy.js";

const NOW = new Date("2026-12-24T12:00:00Z");

const FACTS = {
  asks: [],
  addressedTo: "bulk",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: [],
  kind: "promotion",
  ambiguous: false,
};

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  from: `Shop <deals@${id}.example>`,
  subject: "Winter sale",
  labels: ["INBOX", "CATEGORY_PROMOTIONS"],
  isStarred: false,
  isRead: false,
  autoReadAt: null,
  repliedAt: null,
  threadId: `t-${id}`,
  hasListHeader: null,
  listUnsubscribeMailto: null,
  listUnsubscribeUrl: null,
  ...over,
});

/** The mailbox: these mails, all SILENT and with facts unless told otherwise. */
function arm(
  rows: ReturnType<typeof row>[],
  options: { silent?: string[]; facts?: string[] } = {},
) {
  const ids = rows.map((r) => r.id);
  db.emailMessage.findMany.mockImplementation(async (args) =>
    (args as { select: Record<string, boolean> }).select.subject ? rows : [],
  );
  db.attentionItem.findMany.mockImplementation(async (args) =>
    (args as { where: { tier: unknown } }).where.tier === "SILENT"
      ? (options.silent ?? ids).map((sourceId) => ({ sourceId }))
      : [],
  );
  db.attentionFacts.findMany.mockResolvedValue(
    (options.facts ?? ids).map((sourceId) => ({
      sourceId,
      factsVersion: 1,
      factsSource: "llm",
      facts: FACTS,
      certainFields: [],
      signals: null,
      relationship: null,
    })),
  );
}

const recorded = () => db.mailTidyShadow.createMany.mock.calls.flatMap(([args]) => args.data);
const queries = () =>
  Object.values(db).flatMap((model) =>
    Object.values(model).flatMap((fn) => (fn as ReturnType<typeof vi.fn>).mock.calls),
  );

beforeEach(() => {
  vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "");
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "");
  for (const model of Object.values(db)) {
    if ("findMany" in model) model.findMany.mockReset().mockResolvedValue([]);
  }
  db.mailTidyShadow.count.mockReset().mockResolvedValue(0);
  db.mailTidyShadow.createMany.mockClear();
  captureError.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("who the sweep reaches", () => {
  it("flag off: no query at all", async () => {
    await sweepAutoTidyShadow(NOW);
    expect(queries()).toHaveLength(0);
  });

  it("cohort: the cohort users, without reading any setting", async () => {
    vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u1,u2");
    await sweepAutoTidyShadow(NOW);
    expect(db.automationConfig.findMany).not.toHaveBeenCalled();
    expect(
      db.emailMessage.findMany.mock.calls.map(
        ([args]) => (args as { where: { userId: string } }).where.userId,
      ),
    ).toEqual(["u1", "u2"]);
  });

  it("on: only users whose own switch is on", async () => {
    vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "true");
    db.automationConfig.findMany.mockResolvedValue([{ userId: "u3" }]);
    await sweepAutoTidyShadow(NOW);
    expect(db.automationConfig.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { autoTidyPromotions: true } }),
    );
    expect(db.emailMessage.findMany).toHaveBeenCalledTimes(1);
  });

  it("one user's failure is reported and does not stop the next", async () => {
    vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u1,u2");
    db.emailMessage.findMany.mockRejectedValueOnce(new Error("db down"));
    await expect(sweepAutoTidyShadow(NOW)).resolves.toBeUndefined();
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(db.emailMessage.findMany).toHaveBeenCalledTimes(2);
  });
});

describe("what it records", () => {
  it("looks only at mail that has been in Klorn 1 to 24 hours", async () => {
    await shadowUser("u1", NOW);
    expect(db.emailMessage.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {
        receivedAt: {
          gte: new Date("2026-12-23T12:00:00Z"),
          lte: new Date("2026-12-24T11:00:00Z"),
        },
        createdAt: { lte: new Date("2026-12-24T11:00:00Z") },
      },
    });
  });

  it("writes ids and codes only, no mail text", async () => {
    arm([row("a", { isRead: true, autoReadAt: NOW })]);
    await shadowUser("u1", NOW);
    expect(recorded()).toEqual([
      {
        userId: "u1",
        emailId: "a",
        rule: "promotion",
        outcome: "would_move",
        evidence: ["promotions_label"],
        autoRead: true,
        createdAt: NOW,
      },
    ]);
  });

  it("records a match without facts apart", async () => {
    arm([row("a"), row("b")], { facts: ["a"] });
    expect(await shadowUser("u1", NOW)).toMatchObject({ would_move: 1, no_facts: 1 });
    expect(recorded().map((r) => [r.emailId, r.outcome])).toEqual([
      ["a", "would_move"],
      ["b", "no_facts"],
    ]);
  });

  it("an IMAP list header is evidence without any unsubscribe target", async () => {
    arm([row("a", { labels: ["INBOX"], hasListHeader: true, subject: "할인 쿠폰 도착" })]);
    await shadowUser("u1", NOW);
    expect(recorded()[0]).toMatchObject({ outcome: "would_move", evidence: ["list_header"] });
  });

  it("skips mail that is not SILENT, or is recorded already", async () => {
    arm([row("a"), row("b"), row("c")], { silent: ["a", "b"] });
    db.mailTidyShadow.findMany.mockResolvedValue([{ emailId: "a" }]);
    await shadowUser("u1", NOW);
    expect(recorded().map((r) => r.emailId)).toEqual(["b"]);
  });

  it("stops at the daily cap and counts what is left", async () => {
    arm([row("a"), row("b"), row("c")]);
    db.mailTidyShadow.count.mockResolvedValue(DAILY_MOVE_CAP - 1);
    expect(await shadowUser("u1", NOW)).toMatchObject({ would_move: 1, overCap: 2 });
    expect(recorded()).toHaveLength(1);
  });

  it("reads context for a large mailbox in chunks", async () => {
    arm(Array.from({ length: 201 }, (_, i) => row(`m${i}`)));
    expect(await shadowUser("u1", NOW)).toMatchObject({ would_move: DAILY_MOVE_CAP, overCap: 1 });
    expect(db.attentionFacts.findMany).toHaveBeenCalledTimes(2);
  });
});

describe("what the user did keeps the sender's mail", () => {
  const address = "deals@a.example";
  it.each<[string, () => void]>([
    [
      "wrote to the sender",
      () =>
        db.sentMessage.findMany.mockResolvedValue([
          { to: `Shop <${address.toUpperCase()}>`, threadId: null },
        ]),
    ],
    [
      "replied in the thread",
      () => db.sentMessage.findMany.mockResolvedValue([{ to: "x@y.example", threadId: "t-a" }]),
    ],
    [
      "pinned the sender higher",
      () =>
        db.emailRule.findMany.mockResolvedValue([
          { conditions: { from: [address] }, actionValue: "QUEUE" },
        ]),
    ],
    [
      "has a learned rule for the domain",
      () =>
        db.learnedRule.findMany.mockResolvedValue([
          { pattern: "sender-domain", value: "a.example", tier: "INFO" },
        ]),
    ],
    [
      "granted autonomy to the sender",
      () => db.contactAutonomyGrant.findMany.mockResolvedValue([{ address }]),
    ],
    [
      "the mail has a file",
      () => db.emailAttachment.findMany.mockResolvedValue([{ emailId: "a" }]),
    ],
    [
      "moved the sender's mail to a higher lane",
      () => {
        db.attentionItem.findMany.mockImplementation(async (args) =>
          (args as { where: { isManualOverride?: boolean } }).where.isManualOverride
            ? [{ sourceId: "old" }]
            : [{ sourceId: "a" }],
        );
        db.emailMessage.findMany.mockImplementation(async (args) =>
          (args as { select: Record<string, boolean> }).select.subject
            ? [row("a")]
            : [{ from: `Shop <${address}>` }],
        );
      },
    ],
  ])("%s", async (_name, set) => {
    arm([row("a")]);
    set();
    await shadowUser("u1", NOW);
    expect(recorded()).toEqual([]);
  });

  it("a pin or rule to SILENT does not keep it", async () => {
    arm([row("a")]);
    db.emailRule.findMany.mockResolvedValue([
      { conditions: { from: [address] }, actionValue: "SILENT" },
    ]);
    await shadowUser("u1", NOW);
    expect(recorded()).toHaveLength(1);
  });
});
