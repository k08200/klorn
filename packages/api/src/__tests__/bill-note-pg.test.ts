/**
 * The bill line (mail/bill-note.ts) on a real Postgres: which earlier mail counts,
 * and that the search for it uses an index.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const PG_URL = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import { prisma } from "../db.js";
import { mailNotesFor } from "../mail/mail-notes.js";

const NOW = new Date("2026-12-30T03:00:00Z");
const DAY = 86_400_000;
const SENDER = "bill@power.example";

describe.skipIf(!PG_URL)("the line above a higher bill", () => {
  const [mine, other] = [randomUUID(), randomUUID()];
  let uid = 0;

  async function bill(
    days: number,
    amount: string,
    over: { userId?: string; from?: string; dmarcPass?: boolean | null; account?: string } = {},
  ) {
    uid += 1;
    return prisma.emailMessage.create({
      data: {
        userId: over.userId ?? mine,
        gmailId: `g-${mine}-${uid}`,
        from: `Power <${over.from ?? SENDER}>`,
        fromAddress: over.from ?? SENDER,
        to: "me@example.test",
        subject: "[한빛전력] 전기요금 청구서",
        body: `고객번호 : 0412345678\n청구금액 : ${amount}원${"\n".repeat(20_000)}`,
        labels: ["INBOX"],
        dmarcPass: over.dmarcPass === undefined ? true : over.dmarcPass,
        linkedInboxAccountId: over.account ?? null,
        receivedAt: new Date(NOW.getTime() - days * DAY),
      },
    });
  }
  const noted = async (row: Awaited<ReturnType<typeof bill>>) =>
    (await mailNotesFor(row.userId, row)).bill;

  beforeAll(async () => {
    if (!PG_URL) return;
    await prisma.user.createMany({
      data: [mine, other].map((id) => ({ id, email: `${id}@example.test` })),
    });
  });
  beforeEach(async () => {
    vi.stubEnv("BILL_COMPARE_ENABLED", "on");
    await prisma.emailMessage.deleteMany({ where: { userId: { in: [mine, other] } } });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (PG_URL) await prisma.user.deleteMany({ where: { id: { in: [mine, other] } } });
    await prisma.$disconnect();
  });

  it("gives the numbers of the user's own earlier bills", async () => {
    await bill(90, "43,800");
    await bill(60, "41,200");
    await bill(30, "44,100");
    expect(await noted(await bill(0, "128,100"))).toEqual({
      currency: "KRW",
      amount: 128100,
      more: 84000,
      lastMonth: true,
      earlier: [44100, 41200, 43800].map((amount, i) => ({
        amount,
        receivedAt: new Date(NOW.getTime() - (i + 1) * 30 * DAY).toISOString(),
      })),
      reason: null,
    });
  });

  it.each([
    ["another user's", { userId: other }],
    ["another sender's", { from: "bill@power-example.net" }],
    ["unproven", { dmarcPass: null }],
    ["another connected account's", { account: "inbox-2" }],
  ])("does not count bills that are %s", async (_name, over) => {
    await bill(60, "41,200", over);
    await bill(30, "44,100", over);
    expect(await noted(await bill(0, "128,100"))).toBeNull();
  });

  it("says nothing about an unproven bill, or while closed", async () => {
    await bill(60, "41,200");
    await bill(30, "44,100");
    expect(await noted(await bill(0, "128,100", { dmarcPass: false }))).toBeNull();
    vi.stubEnv("BILL_COMPARE_ENABLED", "off");
    expect(await noted(await bill(0, "128,100"))).toBeNull();
  });

  it("finds the earlier mail through the sender index, not a scan", async () => {
    // A mailbox of 5,000: 50 senders over 200 days.
    await prisma.$executeRaw`
      INSERT INTO "EmailMessage" ("id", "userId", "gmailId", "from", "fromAddress", "to", "subject",
        "labels", "dmarcPass", "receivedAt", "updatedAt")
      SELECT gen_random_uuid()::text, ${mine}, 'bulk-' || n, 'x', 'sender' || (n % 50) || '@a.example',
        'me', 'Hello', '{}', true, ${NOW}::timestamp - (n % 200) * interval '1 day', now()
      FROM generate_series(1, 5000) AS n`;
    await prisma.$executeRawUnsafe('ANALYZE "EmailMessage"');
    const plan = await prisma.$queryRaw<{ "QUERY PLAN": string }[]>`
      EXPLAIN SELECT "id", "subject", "receivedAt" FROM "EmailMessage"
      WHERE "userId" = ${mine} AND "fromAddress" = 'sender7@a.example'
        AND "receivedAt" >= ${new Date(NOW.getTime() - 215 * DAY)} AND "receivedAt" < ${NOW}
        AND "linkedInboxAccountId" IS NULL AND "dmarcPass" = true
      ORDER BY "receivedAt" DESC LIMIT 200`;
    expect(plan.map((row) => row["QUERY PLAN"]).join("\n")).toContain(
      "EmailMessage_userId_fromAddress_receivedAt_idx",
    );
  });
});
