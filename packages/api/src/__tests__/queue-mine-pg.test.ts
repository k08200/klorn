/**
 * Real-Postgres proof of judge/queue-mine.ts: the queries find the user's own
 * QUEUE mail and leave out every other lane, handled mail, another user's mail
 * and mail a later one speaks for. Every mail here is made up.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { prisma } from "../db.js";
import { queueMineMails } from "../judge/queue-mine.js";
import { FACTS_VERSION } from "../judge/v3/facts-schema.js";

const describePg = url ? describe : describe.skip;
const now = new Date("2026-12-30T12:00:00Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
const users = [randomUUID(), randomUUID()];

async function mail(
  subject: string,
  over: {
    userId?: string;
    tier?: string;
    status?: "OPEN" | "RESOLVED" | "DISMISSED";
    manual?: boolean;
    hours?: number;
    threadId?: string;
    from?: string;
    body?: string;
    dmarcPass?: boolean | null;
    facts?: boolean;
  } = {},
) {
  const userId = over.userId ?? users[0];
  const from = over.from ?? "Someone <someone@example.com>";
  const { id } = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId: randomUUID(),
      threadId: over.threadId ?? randomUUID(),
      from,
      fromAddress: /<(.+)>/.exec(from)?.[1] ?? from,
      to: "me@example.com",
      subject,
      body: over.body ?? "Which date suits you?",
      receivedAt: hoursAgo(over.hours ?? 1),
      dmarcPass: over.dmarcPass ?? null,
    },
  });
  await prisma.attentionItem.create({
    data: {
      userId,
      source: "EMAIL",
      sourceId: id,
      type: "REPLY_NEEDED",
      title: subject,
      tier: over.tier ?? "QUEUE",
      status: over.status ?? "OPEN",
      isManualOverride: over.manual ?? false,
    },
  });
  if (over.facts === false) return;
  await prisma.attentionFacts.create({
    data: {
      userId,
      source: "EMAIL",
      sourceId: id,
      factsVersion: FACTS_VERSION,
      factsSource: "llm",
      extractedAt: now,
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
      certainFields: [],
      evidenceCheck: {},
    },
  });
}

describePg("queueMineMails on Postgres", () => {
  beforeAll(async () => {
    for (const id of users) {
      await prisma.user.create({ data: { id, email: `${id}@example.com`, passwordHash: "x" } });
    }
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("finds the user's own QUEUE mail, newest first, and nothing else", async () => {
    await mail("older", { hours: 30 });
    await mail("newer", { hours: 2, dmarcPass: true });
    await mail("first of two", { hours: 20, threadId: "t-two" });
    await mail("last of two", { hours: 10, threadId: "t-two" });
    // None of these may come.
    await mail("push", { tier: "PUSH" });
    await mail("info", { tier: "INFO" });
    await mail("done", { status: "DISMISSED" });
    await mail("answered", { status: "RESOLVED" });
    await mail("moved here by the user", { manual: true });
    await mail("too old", { hours: 24 * 8 });
    await mail("no facts", { facts: false });
    await mail("failed check", { dmarcPass: false });
    await mail("another user's", { userId: users[1] });
    await mail("caution", {
      from: "Pay <pay@stranger.example>",
      body: "Our bank account has changed. Which date suits you?",
    });
    const found = await queueMineMails(users[0], now, { kind: "all" });
    expect(found.map(({ subject }) => subject)).toEqual(["newer", "last of two", "older"]);
    expect(found[0]).toMatchObject({ reason: "answer", linkedInboxAccountId: null });
    expect(found[0].receivedAt).toBeInstanceOf(Date);
    expect(await queueMineMails(users[0], now, { kind: "linked", id: "other" })).toEqual([]);
  });
});
