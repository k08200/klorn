/**
 * Real-Postgres proof of judge/queue-mine.ts: the queries find the user's own
 * QUEUE mail and leave out every other lane, handled mail, another user's mail
 * and mail a later one speaks for. Every mail here is made up.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
/** Every statement the code under test sends. */
const sent = vi.hoisted(() => [] as string[]);
vi.mock("../db.js", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const client = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  client.$on("query", ({ query }) => void sent.push(query));
  return { prisma: client, db: client };
});

import { prisma } from "../db.js";
import { queueMineMails, queueMineSql } from "../judge/queue-mine.js";
import { FACTS_VERSION } from "../judge/v3/facts-schema.js";
import { clearKeptRows } from "../kept-rows-memory.js";
import { clearCautions } from "../mail/mail-caution.js";
import { buildNeedsYou } from "../routes/today-needs-you.js";
import { allReported, startCount } from "./helpers/sent-statements.js";

const describePg = url ? describe : describe.skip;
const now = new Date("2026-12-30T12:00:00Z");
const none = async () => new Set<string>();
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
const users = [randomUUID(), randomUUID(), randomUUID()];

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
    const found = await queueMineMails(users[0], now, { kind: "all" }, none);
    expect(found.map(({ subject }) => subject)).toEqual(["newer", "last of two", "older"]);
    expect(found[0]).toMatchObject({ reason: "answer", linkedInboxAccountId: null });
    expect(found[0].receivedAt).toBeInstanceOf(Date);
    expect(await queueMineMails(users[0], now, { kind: "linked", id: "other" }, none)).toEqual([]);
  });

  it("reads the text of a mail once, and again when the mail or its facts change", async () => {
    const userId = randomUUID();
    users.push(userId);
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.com` } });
    await mail("mine", { userId });
    const { id } = await prisma.emailMessage.findFirstOrThrow({ where: { userId } });
    const read = async () => {
      await startCount(prisma, sent);
      const found = await queueMineMails(userId, now, { kind: "all" }, none);
      await allReported(prisma, sent);
      return [found.length, sent.filter((query) => query.includes('left(e."body"')).length];
    };
    expect(await read()).toEqual([1, 1]);
    expect(await read()).toEqual([1, 0]);

    const facts = { where: { userId, sourceId: id } };
    const row = await prisma.attentionFacts.findFirstOrThrow(facts);
    const set = (threadTurn: string) =>
      prisma.attentionFacts.updateMany({
        ...facts,
        data: { facts: { ...(row.facts as object), threadTurn } },
      });
    await set("none");
    expect(await read()).toEqual([0, 1]);
    expect(await read()).toEqual([0, 0]);
    await set("mine_to_reply");
    expect(await read()).toEqual([1, 1]);

    const relate = { sentCount: 0, inboundCount: 0 };
    await prisma.attentionFacts.updateMany({ ...facts, data: { relationship: relate } });
    await read();
    await prisma.emailMessage.update({ where: { id }, data: { body: "As agreed, which date?" } });
    expect((await read())[1]).toBe(1);
    await prisma.attentionItem.updateMany({ ...facts, data: { status: "DISMISSED" } });
    expect(await read()).toEqual([0, 0]);
  });

  it("adds six small reads to one Home read, four once mail and correspondents are known", async () => {
    const flags = ["UNIFIED_HOME", "SHELL_V3", "PEOPLE_HOME"];
    for (const flag of flags) process.env[flag] = "true";
    const statements = async () => {
      await startCount(prisma, sent);
      const { items } = await buildNeedsYou(users[0], { kind: "all" }, { now, ownQueue: true });
      await allReported(prisma, sent);
      return { reads: sent.length, own: items.filter(({ kind }) => kind === "queueMail").length };
    };
    try {
      clearCautions();
      await statements();
      clearCautions();
      clearKeptRows();
      // What Home keeps without the switch is kept before the count begins.
      await statements();
      const off = await statements();
      process.env.HOME_QUEUE_MINE_ENABLED = "true";
      const first = await statements();
      const again = await statements();
      expect(off.own).toBe(0);
      expect(first.own).toBe(3);
      // Which mail; its text and facts; who the senders are (twice); who answered in Gmail.
      expect([first.reads - off.reads, again.reads - off.reads]).toEqual([6, 4]);
    } finally {
      for (const flag of [...flags, "HOME_QUEUE_MINE_ENABLED"]) delete process.env[flag];
    }
  });

  it("finds a later mail of the conversation by index, in a mailbox of 5,000", async () => {
    await prisma.$executeRaw`
      INSERT INTO "EmailMessage" ("id", "userId", "gmailId", "threadId", "from", "to", "subject", "body", "receivedAt", "updatedAt")
      SELECT 'big-' || i, ${users[2]}, 'g-' || i, 'big-t-' || (i / 2), 'A <a@example.com>', 'me@example.com',
        'Visit', repeat('Which date suits you? ', 100), ${now}::timestamp - make_interval(mins => i * 5), now()
      FROM generate_series(1, 5000) i`;
    await prisma.$executeRaw`
      INSERT INTO "AttentionItem" ("id", "userId", "source", "sourceId", "type", "title", "tier", "status", "updatedAt")
      SELECT 'big-a-' || i, ${users[2]}, 'EMAIL', 'big-' || i, 'REPLY_NEEDED', 'Visit',
        CASE WHEN i % 2 = 0 THEN 'QUEUE' ELSE 'INFO' END, 'OPEN', now()
      FROM generate_series(1, 5000) i`;
    await prisma.$executeRaw`
      INSERT INTO "AttentionFacts" ("id", "userId", "source", "sourceId", "factsVersion", "factsSource", "extractedAt", "facts", "certainFields", "evidenceCheck", "updatedAt")
      SELECT 'big-f-' || i, ${users[2]}, 'EMAIL', 'big-' || i, ${FACTS_VERSION}::int, 'llm', now(),
        '{"asks":[{"kind":"reply"}],"addressedTo":"me_direct","risk":[]}'::jsonb, '{}', '{}'::jsonb, now()
      FROM generate_series(1, 5000) i`;
    await prisma.$executeRawUnsafe('ANALYZE "EmailMessage", "AttentionItem", "AttentionFacts"');
    const plan = await prisma.$queryRaw<Array<{ "QUERY PLAN": string }>>(
      Prisma.sql`EXPLAIN (ANALYZE, BUFFERS) ${queueMineSql(users[2], now, { kind: "all" })}`,
    );
    const text = plan.map((line) => line["QUERY PLAN"]).join("\n");
    if (process.env.SHOW_PLAN) (await import("node:fs")).writeFileSync(process.env.SHOW_PLAN, text);
    expect(text).toContain("EmailMessage_userId_threadId_idx");
    expect(text).not.toMatch(/Seq Scan on "EmailMessage"/);
  });
});
