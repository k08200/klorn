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

/** What Gmail answers when asked for the message's parts. */
const gmail = vi.hoisted(() => ({ file: false as boolean | null, asked: 0 }));
vi.mock("../mail/gmail-file-parts.js", () => ({
  gmailHasFile: async () => {
    gmail.asked += 1;
    return gmail.file;
  },
}));

import { prisma } from "../db.js";
import { FACTS_VERSION } from "../judge/v3/facts-schema.js";
import { clearCautions } from "../mail/mail-caution.js";
import { secondLookFor } from "../mail/second-look-read.js";
import { allReported, startCount } from "./helpers/sent-statements.js";

const describePg = url ? describe : describe.skip;
const userId = randomUUID();
const NOW = new Date("2027-01-12T03:00:00Z");
const DAY = 86_400_000;

async function mail(
  body: string,
  over: {
    from?: string;
    facts?: Record<string, unknown>;
    receivedAt?: Date;
    gmailId?: string;
    threadId?: string;
  } = {},
) {
  const from = over.from ?? "Tess <tess@new.example>";
  const gmailId = over.gmailId ?? randomUUID().replaceAll("-", "");
  const row = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId,
      // The first mail of its thread, as Gmail names it.
      threadId: over.threadId ?? gmailId,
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
const token = (importedAt: Date | null) =>
  prisma.userToken.create({
    data: {
      userId,
      provider: "google",
      accessToken: "x",
      sentHistoryImportedAt: importedAt,
    } as never,
  });
/** The Sent import is done, and received mail reaches back. */
async function fullHistory() {
  await token(NOW);
  await mail("Old", {
    from: "Shop <s@shop.example>",
    receivedAt: new Date(NOW.getTime() - 90 * DAY),
  });
}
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
    gmail.file = false;
    gmail.asked = 0;
  });
  afterEach(async () => {
    delete process.env.MAIL_SECOND_LOOK_ENABLED;
    for (const table of [
      "emailMessage",
      "calendarEvent",
      "sentMessage",
      "attentionFacts",
      "userToken",
      "linkedInboxAccount",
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
    await startCount(prisma, sent);
    expect(await kinds(row)).toEqual([]);
    await allReported(prisma, sent);
    expect(sent).toHaveLength(0);
    process.env.MAIL_SECOND_LOOK_ENABLED = "true";
    const plain = await mail("Lunch was great, thank you.");
    await startCount(prisma, sent);
    expect(await kinds(plain)).toEqual([]);
    await allReported(prisma, sent);
    expect(sent).toHaveLength(1);
  });

  it("a missing file is said only when Gmail itself has none", async () => {
    const row = await mail("The logo file is attached.");
    expect(await kinds(row)).toEqual(["missingFile"]);
    gmail.file = true;
    expect(await kinds(row)).toEqual([]);
    gmail.file = null;
    expect(await kinds(row)).toEqual([]);
    gmail.asked = 0;
    expect(await kinds(row, true)).toEqual([]);
    await kinds(await mail("Lunch was great."));
    expect(gmail.asked).toBe(0);
  });

  it.each([
    "outlook:me@out.example:AAMk1",
    "naver-imap:me@naver.example:12",
    "klorn:77",
  ])("an Outlook, IMAP or Klorn mail proves nothing about files or history: %s", async (gmailId) => {
    await fullHistory();
    const text = "The file is attached. Following our call yesterday, please go ahead.";
    expect(await kinds(await mail(text, { gmailId }))).toEqual([]);
    expect(gmail.asked).toBe(0);
  });

  describe("an agreement no mail shows", () => {
    const claim = "Following our call yesterday, please go ahead.";
    const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
    const sentTo = (to: string, threadId = randomUUID()) =>
      prisma.sentMessage.create({
        data: {
          userId,
          gmailId: randomUUID(),
          threadId,
          inbox: "primary",
          to,
          subject: "Banners",
          sentAt: daysAgo(3),
        },
      });

    it("is said once the user's mail is all there", async () => {
      await fullHistory();
      expect(await kinds(await mail(claim))).toEqual(["claimsPast"]);
    });

    it("not in a new account: no import yet, or no old mail", async () => {
      expect(await kinds(await mail(claim))).toEqual([]);
      await token(NOW);
      expect(await kinds(await mail(claim, { from: "Ann <ann@new.example>" }))).toEqual([]);
      await prisma.userToken.deleteMany({ where: { userId } });
      await token(null);
      await mail("Old", { from: "Shop <s@shop.example>", receivedAt: daysAgo(90) });
      expect(await kinds(await mail(claim, { from: "Bo <bo@new.example>" }))).toEqual([]);
    });

    it("not while another inbox of the user is not read in full", async () => {
      await fullHistory();
      await prisma.linkedInboxAccount.create({
        data: { userId, email: "me@out.example", provider: "OUTLOOK" } as never,
      });
      expect(await kinds(await mail(claim))).toEqual([]);
    });

    it("not for somebody who wrote last week, or yesterday", async () => {
      await fullHistory();
      await mail("Hi", { receivedAt: daysAgo(7) });
      expect(await kinds(await mail(claim))).toEqual([]);
      await mail("Hi", { from: "Ann <ann@new.example>", receivedAt: daysAgo(1) });
      expect(await kinds(await mail(claim, { from: "ann@new.example" }))).toEqual([]);
    });

    it("not for somebody the user wrote to", async () => {
      await fullHistory();
      await sentTo("Tess <tess@new.example>");
      expect(await kinds(await mail(claim))).toEqual([]);
    });

    it("not in a thread that had a mail before, known here or not", async () => {
      await fullHistory();
      await sentTo("Info <info@new.example>", "t-1");
      expect(await kinds(await mail(claim, { gmailId: "outlook:x", threadId: "t-1" }))).toEqual([]);
      // Gmail names a thread after its first mail: this one is an answer.
      expect(await kinds(await mail(claim, { threadId: "18c0ffee" }))).toEqual([]);
    });
  });

  it("gift card numbers wanted by a new address", async () => {
    const ask = "Could you buy five gift cards for the team and send me the codes?";
    expect(await secondLookFor(userId, await mail(ask), false, NOW)).toEqual([
      { kind: "scamAsk", giftCards: true },
    ]);
    await mail("Hi", { from: "Ann <ann@new.example>", receivedAt: new Date(NOW.getTime() - DAY) });
    expect(await kinds(await mail(ask, { from: "Ann <ann@new.example>" }))).toEqual([]);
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
});
