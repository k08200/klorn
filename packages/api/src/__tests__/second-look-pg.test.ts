/**
 * Real-Postgres proof of mail/second-look-read.ts: each note needs its fact from
 * the user's own rows, and an ordinary mail costs one read. Made-up mail only.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
const sent = vi.hoisted(() => [] as string[]);
vi.mock("../db.js", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const client = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  client.$on("query", ({ query }) => void sent.push(query));
  return { prisma: client, db: client };
});

import { prisma } from "../db.js";
import { FACTS_VERSION } from "../judge/v3/facts-schema.js";
import { clearCautions } from "../mail/mail-caution.js";
import { secondLookFor } from "../mail/second-look-read.js";

const describePg = url ? describe : describe.skip;
const userId = randomUUID();
const NOW = new Date("2027-01-12T03:00:00Z");
const DAY = 86_400_000;

async function mail(
  body: string,
  over: { from?: string; facts?: Record<string, unknown>; receivedAt?: Date } = {},
) {
  const from = over.from ?? "Tess <tess@new.example>";
  const row = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId: randomUUID(),
      threadId: randomUUID(),
      from,
      fromAddress: /<(.+)>/.exec(from)?.[1] ?? from,
      to: "me@example.com",
      subject: "Hello",
      body,
      labels: ["INBOX"],
      receivedAt: over.receivedAt ?? NOW,
    },
  });
  if (over.facts) {
    await prisma.attentionFacts.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId: row.id,
        factsVersion: FACTS_VERSION,
        factsSource: "llm",
        extractedAt: NOW,
        facts: {
          asks: [],
          addressedTo: "me_direct",
          threadTurn: "none",
          event: null,
          transaction: null,
          risk: [],
          kind: "work_thread",
          ambiguous: false,
          ...over.facts,
        },
        certainFields: [],
        evidenceCheck: {},
      },
    });
  }
  return row;
}
const at = (iso: string) => ({
  event: { proposedTimes: [iso], hasInvite: false, conflict: null },
});
const event = (iso: string) =>
  prisma.calendarEvent.create({
    data: {
      userId,
      title: "Something",
      startTime: new Date(iso),
      endTime: new Date(Date.parse(iso) + 3_600_000),
    },
  });
const kinds = async (row: Awaited<ReturnType<typeof mail>>, hasFile = false) =>
  (await secondLookFor(userId, row, hasFile, NOW)).map(({ kind }) => kind);

describePg("secondLookFor on Postgres", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: { id: userId, email: `${userId}@example.com`, passwordHash: "x" },
    });
  });
  beforeEach(() => {
    process.env.MAIL_SECOND_LOOK_ENABLED = "true";
    clearCautions();
  });
  afterEach(async () => {
    delete process.env.MAIL_SECOND_LOOK_ENABLED;
    for (const table of [
      "emailMessage",
      "calendarEvent",
      "sentMessage",
      "attentionFacts",
    ] as const) {
      await (prisma[table] as { deleteMany: (q: unknown) => Promise<unknown> }).deleteMany({
        where: { userId },
      });
    }
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("closed, it reads nothing; open, an ordinary mail costs one read", async () => {
    const row = await mail("The file is attached. As agreed on the phone.");
    delete process.env.MAIL_SECOND_LOOK_ENABLED;
    sent.length = 0;
    expect(await kinds(row)).toEqual([]);
    expect(sent).toHaveLength(0);
    process.env.MAIL_SECOND_LOOK_ENABLED = "true";
    const plain = await mail("Lunch was great, thank you.");
    sent.length = 0;
    expect(await kinds(plain)).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("a missing file is said only when there is none", async () => {
    const row = await mail("The logo file is attached.");
    expect(await kinds(row)).toEqual(["missingFile"]);
    expect(await kinds(row, true)).toEqual([]);
  });

  it("an agreement is doubted for a stranger, not for somebody with a history", async () => {
    const claim = "Following our call yesterday, please go ahead.";
    expect(await kinds(await mail(claim))).toEqual(["claimsPast"]);
    const known = "Omar <omar@old.example>";
    await mail("Hi", { from: known, receivedAt: new Date(NOW.getTime() - 60 * DAY) });
    expect(await kinds(await mail(claim, { from: known }))).toEqual([]);
  });

  it("a stored suspicion is said about a stranger", async () => {
    const risk = { risk: ["phishing_suspect"] };
    expect(await kinds(await mail("Please confirm.", { facts: risk }))).toEqual(["scamAsk"]);
  });

  it("a settled hour is held against the calendar, once one is in use", async () => {
    const three = "2027-01-13T06:00:00.000Z";
    const row = await mail("See you tomorrow at 3 pm.", { facts: at(three) });
    // No event at all: the user keeps no calendar here.
    expect(await kinds(row)).toEqual([]);
    await event("2027-01-20T06:00:00Z");
    expect(await secondLookFor(userId, row, false, NOW)).toEqual([
      { kind: "notInCalendar", at: three },
    ]);
    // A plain statement of the hour is enough; a question is a proposal.
    const plain = await mail("The builder is in the flat at 3 pm on Wednesday.", {
      facts: at(three),
    });
    expect(await kinds(plain)).toEqual(["notInCalendar"]);
    const asks = await mail("Is 3 pm on Wednesday right for you?", { facts: at(three) });
    expect(await kinds(asks)).toEqual([]);
    await event("2027-01-13T06:15:00Z");
    expect(await kinds(row)).toEqual([]);
  });

  it("'as you asked' is doubted when the user never wrote to the address", async () => {
    const body = "As you asked, I moved Thursday's meeting to 8 am.";
    const row = await mail(body, { facts: {} });
    expect(await kinds(row)).toEqual(["noSuchRequest"]);
    await prisma.sentMessage.create({
      data: {
        userId,
        gmailId: randomUUID(),
        threadId: randomUUID(),
        inbox: "primary",
        to: "Tess <tess@new.example>",
        subject: "Meeting",
        sentAt: new Date(NOW.getTime() - DAY),
      },
    });
    clearCautions();
    expect(await kinds(row)).toEqual([]);
  });
});
