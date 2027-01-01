/**
 * Real-Postgres proof of the scan behind backfillEmailAttentionItems: which mails
 * count as unjudged, how many, and in what order. Every mail here is made up.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const client = new PrismaClient();
  return { prisma: client, db: client };
});
const judged = vi.hoisted(() => [] as string[]);
vi.mock("../judge/judge-context.js", () => ({ buildJudgeContext: vi.fn(async () => ({})) }));
vi.mock("../judge/poc-judge.js", () => ({
  judgeEmail: vi.fn(async ({ subject }: { subject: string }) => {
    judged.push(subject);
    return { tier: "QUEUE", reason: "r", features: {}, source: "llm" };
  }),
}));
vi.mock("../judge/attention-mirror.js", () => ({ upsertAttentionForEmailJudgement: vi.fn() }));
vi.mock("../notify/conversations-updated.js", () => ({ notifyConversationsUpdated: vi.fn() }));

import { prisma } from "../db.js";
import { backfillEmailAttentionItems } from "../judge/email-firewall.js";

const describePg = url ? describe : describe.skip;
const users = [randomUUID(), randomUUID()];
const HOUR = 3_600_000;

async function mail(
  subject: string,
  hoursAgo: number,
  over: { userId?: string; itemFor?: string; source?: "EMAIL" | "TASK"; createdAt?: Date } = {},
) {
  const userId = over.userId ?? users[0];
  const { id } = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId: randomUUID(),
      from: "Someone <someone@example.com>",
      to: "me@example.com",
      subject,
      receivedAt: new Date(Date.now() - hoursAgo * HOUR),
      ...(over.createdAt ? { createdAt: over.createdAt } : {}),
    },
  });
  if (!over.itemFor) return;
  await prisma.attentionItem.create({
    data: {
      userId: over.itemFor,
      source: over.source ?? "EMAIL",
      sourceId: id,
      type: "REPLY_NEEDED",
      title: subject,
    },
  });
}

describePg("the backfill scan (Postgres)", () => {
  beforeAll(async () => {
    for (const id of users) await prisma.user.create({ data: { id, email: `${id}@example.com` } });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    judged.length = 0;
    await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
    await prisma.attentionItem.deleteMany({ where: { userId: { in: users } } });
  });

  it("finds the user's own recent mails without an item, oldest first", async () => {
    await mail("new", 1);
    await mail("old", 48);
    await mail("judged", 2, { itemFor: users[0] });
    await mail("only a task", 3, { itemFor: users[0], source: "TASK" });
    await mail("too old", 24 * 15);
    await mail("another user's", 1, { userId: users[1] });
    expect(await backfillEmailAttentionItems(users[0])).toBe(3);
    expect(judged).toEqual(["old", "only a task", "new"]);
  });

  it("takes a batch at a time, from the newest mails only", async () => {
    for (let i = 0; i < 12; i += 1) await mail(`${i}`, 300 - i);
    expect(await backfillEmailAttentionItems(users[0])).toBe(10);
    expect(judged).toEqual(Array.from({ length: 10 }, (_, i) => `${i}`));
    // Judged mail fills the scan: what lies behind it is not looked at.
    judged.length = 0;
    for (let i = 0; i < 195; i += 1) await mail("judged", 1, { itemFor: users[0] });
    expect(await backfillEmailAttentionItems(users[0])).toBe(5);
    expect(judged).toEqual(["7", "8", "9", "10", "11"]);
  });

  it("leaves very young mail to the inline judge for a user under the policy", async () => {
    vi.stubEnv("JUDGE_V3_POLICY", "true");
    vi.stubEnv("JUDGE_V3_SHADOW", "true");
    await mail("young", 1);
    await mail("settled", 1, { createdAt: new Date(Date.now() - HOUR) });
    await backfillEmailAttentionItems(users[0]);
    expect(judged).toEqual(["settled"]);
  });
});
