/**
 * DUE_HORIZON on the lane read path (deadline plan stage SB): GET /api/email
 * lane pages and GET /api/email/:id/reader-context. While the flag is off
 * nothing changes. While it is on, lane pages and the reader carry a v3 block
 * with each mail's deadline (bucketed in the user's zone), and the QUEUE lane
 * and its neighbours sort by deadline. Lanes are never touched; the v3 policy's
 * own fields (ranks, Today's budget) still need the policy.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

const userTokenFindFirst = vi.hoisted(() => vi.fn(async () => null as unknown));
const emailFindMany = vi.hoisted(() => vi.fn(async (_args: unknown) => [] as unknown[]));
const emailFindFirst = vi.hoisted(() => vi.fn(async (_args: unknown) => null as unknown));
const attentionFindMany = vi.hoisted(() => vi.fn(async (_args: unknown) => [] as unknown[]));
const attentionFindFirst = vi.hoisted(() => vi.fn(async (_args: unknown) => null as unknown));
const factsFindMany = vi.hoisted(() => vi.fn(async (_args: unknown) => [] as unknown[]));
const commitmentFindMany = vi.hoisted(() => vi.fn(async (_args: unknown) => [] as unknown[]));
const queryRaw = vi.hoisted(() => vi.fn(async (_sql: unknown) => [] as unknown[]));

vi.mock("../db.js", () => {
  const prisma = {
    userToken: { findFirst: userTokenFindFirst },
    emailMessage: {
      findMany: emailFindMany,
      findFirst: emailFindFirst,
      count: vi.fn(async () => 0),
    },
    attentionItem: { findMany: attentionFindMany, findFirst: attentionFindFirst },
    attentionFacts: { findMany: factsFindMany },
    commitment: { findMany: commitmentFindMany },
    contactEngagementScore: { findFirst: vi.fn(async () => null) },
    senderLabel: { findMany: vi.fn(async () => []) },
    linkedInboxAccount: { findFirst: vi.fn(async () => null) },
    notification: { count: vi.fn(async () => 0) },
    automationConfig: {
      findUnique: vi.fn(async () => ({ timezone: "Asia/Seoul", interruptBudget: 3 })),
    },
    $queryRaw: queryRaw,
    $executeRaw: vi.fn(async () => 0),
    user: {
      findUnique: vi.fn(async () => ({
        id: "user-1",
        plan: "FREE",
        role: "USER",
        companyDomains: [],
        notificationLanguage: "en",
      })),
    },
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
  } as Record<string, unknown>;
  prisma.$transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma));
  return { prisma, db: prisma };
});
vi.mock("../mail/email-attachments.js", () => ({
  summarizeEmailAttachmentsByEmail: vi.fn(async () => ({})),
  listCandidateProfilesByEmail: vi.fn(async () => ({})),
}));
vi.mock("../mail/email-candidate-intake.js", () => ({
  listCandidateIntakesByEmail: vi.fn(async () => ({})),
  syncCandidateIntakeForEmail: vi.fn(async () => null),
}));
vi.mock("../learning/trust-score.js", () => ({
  getTrustScoresBulk: vi.fn(async () => new Map()),
}));

const TOKEN = signToken({ userId: "user-1", email: "t@e.com" });
// Wednesday 2026-12-16 15:00 KST.
const NOW = new Date("2026-12-16T06:00:00.000Z");

async function get(url: string) {
  const { emailRoutes } = await import("../routes/email.js");
  const app = Fastify();
  await app.register(emailRoutes, { prefix: "/api/email" });
  const res = await app.inject({
    method: "GET",
    url,
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  await app.close();
  return res;
}

function dbRow(id: string, subject: string) {
  return {
    id,
    gmailId: `g-${id}`,
    threadId: `t-${id}`,
    linkedInboxAccountId: null,
    from: "Sender <sender@x.com>",
    to: "me@x.com",
    subject,
    snippet: "snippet",
    labels: ["INBOX"],
    isRead: false,
    isStarred: false,
    priority: "NORMAL",
    category: null,
    summary: null,
    keyPoints: null,
    actionItems: null,
    sentiment: null,
    needsReply: false,
    needsReplyReason: null,
    needsReplyConfidence: null,
    receivedAt: new Date("2026-12-15T00:00:00.000Z"),
  };
}

const sqlTexts = () =>
  queryRaw.mock.calls.map(([sql]) =>
    (sql as { strings: string[] }).strings.join("?").replace(/\s+/g, " "),
  );
const pageSql = () => sqlTexts().find((text) => !text.includes("COUNT(*)")) ?? "";

const ROW = (sourceId: string, tier: string) => ({
  sourceId,
  tier,
  status: "OPEN",
  heldAt: null,
  isManualOverride: false,
  agentTierSetAt: null,
  v3PolicyVersion: null,
  v3Decision: null,
  v3Due: null,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.MAIL_V2 = "true";
  userTokenFindFirst.mockResolvedValue({
    id: "token-1",
    userId: "user-1",
    provider: "google",
    accessToken: "token",
    refreshToken: null,
    expiresAt: null,
    gmailWatchHistoryId: null,
    gmailWatchExpiresAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  });
  emailFindMany.mockReset();
  emailFindMany.mockResolvedValue([dbRow("e1", "Contract"), dbRow("e2", "Plain")]);
  attentionFindMany.mockReset();
  attentionFindMany.mockImplementation(async (args: unknown) => {
    const select = (args as { select: Record<string, unknown> }).select;
    if (select.v3Decision) return [ROW("e1", "QUEUE"), ROW("e2", "QUEUE")];
    return [];
  });
  factsFindMany.mockReset();
  factsFindMany.mockResolvedValue([
    {
      sourceId: "e1",
      facts: {
        asks: [{ kind: "reply", due: "2026-12-16T21:00:00+09:00", evidence: "오늘 9시까지" }],
      },
    },
  ]);
  commitmentFindMany.mockReset();
  commitmentFindMany.mockResolvedValue([]);
  queryRaw.mockReset();
  queryRaw.mockImplementation(async (sql: unknown) => {
    const text = (sql as { strings: string[] }).strings.join("?");
    return text.includes("COUNT(*)") ? [{ total: 2 }] : [{ id: "e1" }, { id: "e2" }];
  });
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.MAIL_V2;
  delete process.env.DUE_HORIZON;
  delete process.env.JUDGE_V3_POLICY;
  delete process.env.JUDGE_V3_SHADOW;
});

describe("GET /api/email — DUE_HORIZON off (the default)", () => {
  it("keeps the QUEUE page newest first with no v3 block, and reads no deadline", async () => {
    const res = await get("/api/email?tier=QUEUE");
    expect(res.statusCode).toBe(200);
    expect(pageSql()).toContain('ORDER BY e."receivedAt" DESC, e."id" DESC');
    expect(pageSql()).not.toContain("AttentionFacts");
    expect(res.json().emails[0]).not.toHaveProperty("v3");
    expect(factsFindMany).not.toHaveBeenCalled();
    expect(commitmentFindMany).not.toHaveBeenCalled();
  });

  it("under the v3 policy the block keeps its exact earlier shape", async () => {
    process.env.JUDGE_V3_POLICY = "true";
    process.env.JUDGE_V3_SHADOW = "true";
    const body = (await get("/api/email?tier=QUEUE")).json();
    expect(Object.keys(body.emails[0].v3).sort()).toEqual(
      ["due", "held", "policyVersion", "rank", "reasons", "threadTurn"].sort(),
    );
    expect(pageSql()).not.toContain("AttentionFacts");
  });
});

describe("GET /api/email — DUE_HORIZON on", () => {
  beforeEach(() => {
    process.env.DUE_HORIZON = "true";
  });

  it("sorts the QUEUE by deadline and puts each mail's deadline on its v3 block", async () => {
    const res = await get("/api/email?tier=QUEUE");
    expect(res.statusCode).toBe(200);
    const order = pageSql();
    expect(order).toContain('FROM "AttentionFacts" f');
    expect(order).toContain('FROM "Commitment" c');
    expect(order).toContain('a."v3Due"');
    const body = res.json();
    expect(body.emails[0].v3).toEqual({
      policyVersion: null,
      rank: null,
      held: false,
      due: "2026-12-16T12:00:00.000Z",
      threadTurn: null,
      reasons: [],
      dueBucket: "today",
      dueEvidence: "오늘 9시까지",
      dueSource: "ask",
      dueDays: 0,
      // Nine in the morning or in the evening: the words do not say.
      dueTimeKnown: false,
    });
    expect(body.emails[1].v3).toMatchObject({
      due: null,
      dueBucket: null,
      dueEvidence: null,
      dueSource: null,
      dueDays: null,
    });
    // The v3 policy's own fields still need the policy.
    expect(body).not.toHaveProperty("rankedAt");
    expect(body).not.toHaveProperty("interruptBudget");
    // Every deadline read is the caller's.
    for (const [args] of factsFindMany.mock.calls) {
      expect((args as { where: { userId: string } }).where.userId).toBe("user-1");
    }
  });

  it("other lanes keep their time order but carry the deadline", async () => {
    attentionFindMany.mockImplementation(async (args: unknown) => {
      const select = (args as { select: Record<string, unknown> }).select;
      return select.v3Decision ? [ROW("e1", "PUSH")] : [];
    });
    const res = await get("/api/email?tier=PUSH");
    expect(pageSql()).toContain('ORDER BY e."receivedAt" DESC, e."id" DESC');
    expect(pageSql()).not.toContain("AttentionFacts");
    expect(res.json().emails[0].v3).toMatchObject({ dueBucket: "today", dueSource: "ask" });
  });

  it("INFO mail shows no deadline read from its asks", async () => {
    attentionFindMany.mockImplementation(async (args: unknown) => {
      const select = (args as { select: Record<string, unknown> }).select;
      return select.v3Decision ? [ROW("e1", "INFO")] : [];
    });
    const res = await get("/api/email?tier=INFO");
    expect(res.json().emails[0].v3).toMatchObject({ due: null, dueBucket: null });
  });

  it("the plain list (no lane) is unchanged", async () => {
    const res = await get("/api/email");
    expect(res.json().emails[0]).not.toHaveProperty("v3");
  });

  it("with the v3 policy too: deadline order replaces the score, ranks and rankedAt stay", async () => {
    process.env.JUDGE_V3_POLICY = "true";
    process.env.JUDGE_V3_SHADOW = "true";
    const body = (await get("/api/email?tier=QUEUE&page=2")).json();
    expect(pageSql()).toContain('FROM "AttentionFacts" f');
    expect(pageSql()).toContain('a."heldAt"');
    expect(typeof body.rankedAt).toBe("string");
    expect(body.emails[0].v3).toMatchObject({ rank: 51, dueBucket: "today" });
  });

  it("a failed deadline read shows no deadline, never fails the page", async () => {
    factsFindMany.mockRejectedValue(new Error("db down"));
    const res = await get("/api/email?tier=QUEUE");
    expect(res.statusCode).toBe(200);
    expect(res.json().emails[0].v3).toMatchObject({ due: null, dueBucket: null });
  });

  it("cohort mode reaches only the cohort", async () => {
    process.env.DUE_HORIZON = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "someone-else";
    try {
      const res = await get("/api/email?tier=QUEUE");
      expect(res.json().emails[0]).not.toHaveProperty("v3");
    } finally {
      delete process.env.ROLLOUT_COHORT_USER_IDS;
    }
  });
});

describe("GET /api/email/:id/reader-context — DUE_HORIZON", () => {
  const MAIL = {
    id: "e1",
    from: "Ada <ada@example.com>",
    subject: "Contract",
    category: null,
    labels: ["INBOX"],
    linkedInboxAccountId: null,
  };
  beforeEach(() => {
    emailFindFirst.mockReset();
    emailFindFirst.mockResolvedValue(MAIL);
    attentionFindFirst.mockReset();
    attentionFindFirst.mockResolvedValue({ ...ROW("e1", "QUEUE"), tierReason: null });
    queryRaw.mockImplementation(async () => []);
  });

  it("off: no v3 block, neighbours newest first", async () => {
    const res = await get("/api/email/e1/reader-context?tier=QUEUE");
    expect(res.statusCode).toBe(200);
    expect(res.json()).not.toHaveProperty("v3");
    expect(sqlTexts().join(" ")).not.toContain("AttentionFacts");
  });

  it("on: the v3 block carries the deadline, and neighbours walk the deadline order", async () => {
    process.env.DUE_HORIZON = "true";
    const res = await get("/api/email/e1/reader-context?tier=QUEUE");
    expect(res.statusCode).toBe(200);
    expect(res.json().v3).toMatchObject({
      policyVersion: null,
      due: "2026-12-16T12:00:00.000Z",
      dueBucket: "today",
      dueEvidence: "오늘 9시까지",
      dueSource: "ask",
      dueDays: 0,
    });
    const neighbourSql = sqlTexts().find((text) => text.includes("ROW_NUMBER()")) ?? "";
    expect(neighbourSql).toContain('FROM "AttentionFacts" f');
    // The item's v3 columns were read so a decided v3Due can win.
    const select = (attentionFindFirst.mock.calls[0]?.[0] as { select: Record<string, unknown> })
      .select;
    expect(select).toMatchObject({ v3Due: true, v3Decision: true, tier: true });
  });
});
