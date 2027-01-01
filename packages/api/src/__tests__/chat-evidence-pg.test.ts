/**
 * Real-Postgres proof of agentcore/chat-evidence.ts: what was said in another
 * language, or with the name spelled another way, is found in the stored mail, its
 * passage word for word. Made-up mail only. Skipped unless KLORN_TEST_PG_URL points
 * at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { anyWordPattern, findEvidence } from "../agentcore/chat-evidence.js";
import { OPEN_PLAN, type QuestionPlan } from "../agentcore/chat-plan.js";
import { prisma } from "../db.js";

const describePg = url ? describe : describe.skip;
const userId = randomUUID();
const other = randomUUID();
const NOW = new Date("2027-01-12T03:00:00Z");
const DAY = 86_400_000;
const ZONE = "Asia/Seoul";

const plan = (over: Partial<QuestionPlan>): QuestionPlan => ({
  ...OPEN_PLAN,
  thinking: false,
  prepares: false,
  calendar: false,
  ...over,
});
const filler = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `Paragraph ${i} of plain talk about nothing in particular.`,
  ).join("\n");

let count = 0;
async function mail(from: string, subject: string, body: string, daysAgo: number, over = {}) {
  const gmailId = `g-${++count}`;
  await prisma.emailMessage.create({
    data: {
      userId,
      gmailId,
      threadId: gmailId,
      from,
      to: "me@example.com",
      subject,
      body,
      labels: ["INBOX"],
      receivedAt: new Date(NOW.getTime() - daysAgo * DAY),
      ...over,
    },
  });
  return gmailId;
}
const ids = async (over: Partial<QuestionPlan>) =>
  (await findEvidence(userId, plan(over), ZONE, NOW)).mails.map((m) => m.id);

describe("anyWordPattern", () => {
  it("takes a name with a gap, a hyphen or neither, and no regular expression from a word", () => {
    expect(anyWordPattern(["Min-su Kim"])).toBe("\\mMin[\\s-]*su[\\s-]*Kim");
    expect(anyWordPattern(["a.b*", "청구서"])).toBe("\\ma\\.b\\*|청구서");
  });
});

describePg("findEvidence", () => {
  let invoice = "";
  let lease = "";
  let trip = "";
  beforeAll(async () => {
    for (const id of [userId, other])
      await prisma.user.create({ data: { id, email: `${id}@example.com`, passwordHash: "x" } });
    invoice = await mail(
      "Minsu Kim <minsu@acme.example>",
      "January invoice",
      `${filler(60)}\nPlease pay USD 1,240 by January 25.\n${filler(60)}`,
      3,
    );
    lease = await mail(
      "김민수 <ms@other.example>",
      "임대 계약",
      "보증금은 2월 1일까지 부탁드립니다.",
      40,
    );
    trip = await mail("王芳 <wang@travel.example>", "行程", "航班改到 3 月 4 日上午 9 点。", 10);
    for (let i = 0; i < 30; i++)
      await mail(
        `Shop <s${i}@shop.example>`,
        `Sale ${i}`,
        "Big discounts, possibility of more.",
        i,
        {
          listUnsubscribeUrl: "https://shop.example/u",
        },
      );
    await mail("Thrown Away <x@acme.example>", "invoice", "Please pay.", 1, { labels: ["TRASH"] });
    await prisma.emailMessage.create({
      data: {
        userId: other,
        gmailId: "not-mine",
        from: "Minsu Kim <minsu@acme.example>",
        to: "x",
        subject: "invoice",
        body: "invoice",
        receivedAt: NOW,
      },
    });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, other] } } });
    await prisma.$disconnect();
  });

  it("finds an English mail for a Korean question, with its passage word for word", async () => {
    const found = await findEvidence(
      userId,
      plan({ words: [["청구서", "invoice", "账单"]], people: [["김민수", "Minsu", "Min-su Kim"]] }),
      ZONE,
      NOW,
    );
    expect(found.enough).toBe(true);
    expect(found.mails[0].id).toBe(invoice);
    const quotes = (found.mails[0].quotes as string[]).join("\n");
    expect(quotes).toContain("Please pay USD 1,240 by January 25.");
    expect(quotes.length).toBeLessThan(2_000);
    expect(found.mails[0].more).toBe(true);
    expect(found.mails.map((m) => m.id)).not.toContain("not-mine");
  });

  it("finds a name in its own script and a Chinese mail by words in all languages", async () => {
    expect((await ids({ people: [["Minsu", "김민수"]], words: [["deposit", "보증금"]] }))[0]).toBe(
      lease,
    );
    expect((await ids({ words: [["flight", "항공편", "航班"]] }))[0]).toBe(trip);
  });

  it("says that nothing holds all of it", async () => {
    const found = await findEvidence(
      userId,
      plan({ people: [["김민수", "Minsu"]], words: [["wedding", "결혼식", "婚礼"]] }),
      ZONE,
      NOW,
    );
    expect(found.enough).toBe(false);
    expect(found.total).toBe(0);
    expect(await ids({ words: [["bill"]] })).toEqual([]);
  });

  it("keeps to the days named, and lists them when nothing else is named", async () => {
    expect(await ids({ words: [["invoice"]], after: "2027-01-12" })).toEqual([]);
    const day = await findEvidence(
      userId,
      plan({ after: "2027-01-09", before: "2027-01-09" }),
      ZONE,
      NOW,
    );
    expect(day.mails.map((m) => m.id)).toContain(invoice);
    expect(day.mails).toHaveLength(2);
  });

  it("does not throw when the search fails", async () => {
    const found = await findEvidence(userId, plan({ words: [["a\u0000b"]] }), ZONE, NOW);
    expect(found).toMatchObject({ mails: [], enough: false });
  });
});
