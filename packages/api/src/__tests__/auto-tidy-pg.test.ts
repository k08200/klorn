/**
 * Real-Postgres proof of the auto-tidy shadow sweep (mail/auto-tidy.ts): the
 * queries find the mail and what protects it, each match is recorded once, and
 * the mail itself is left exactly as it was.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { prisma } from "../db.js";
import { shadowUser } from "../mail/auto-tidy.js";

const describePg = url ? describe : describe.skip;
const createdUsers: string[] = [];
const HOUR = 3_600_000;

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

async function newUser(): Promise<string> {
  const user = await prisma.user.create({ data: { email: `tidy-${randomUUID()}@test.local` } });
  createdUsers.push(user.id);
  return user.id;
}

async function promotion(
  userId: string,
  sender: string,
  over: { subject?: string; labels?: string[]; ageHours?: number; tier?: string } = {},
): Promise<string> {
  const at = new Date(Date.now() - (over.ageHours ?? 2) * HOUR);
  const { id } = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId: `gm-${randomUUID()}`,
      threadId: `t-${randomUUID()}`,
      from: `Shop <${sender}>`,
      to: "me@test.local",
      subject: over.subject ?? "Winter sale",
      labels: over.labels ?? ["INBOX", "CATEGORY_PROMOTIONS"],
      receivedAt: at,
      createdAt: at,
    },
  });
  await prisma.attentionItem.create({
    data: {
      userId,
      source: "EMAIL",
      sourceId: id,
      type: "REPLY_NEEDED",
      title: "x",
      tier: over.tier ?? "SILENT",
    },
  });
  await prisma.attentionFacts.create({
    data: {
      userId,
      source: "EMAIL",
      sourceId: id,
      factsVersion: 1,
      factsSource: "llm",
      extractedAt: at,
      facts: FACTS,
      certainFields: [],
      evidenceCheck: { checked: 0, dropped: [] },
      issues: [],
      escalateReasons: [],
    },
  });
  return id;
}

afterAll(async () => {
  if (url) await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
});

describePg("auto-tidy shadow on Postgres", () => {
  it("records each match once and leaves the mail where it is", async () => {
    const userId = await newUser();
    const promo = await promotion(userId, "deals@a.example");
    const marked = await promotion(userId, "ad@b.example", {
      subject: "(광고) 겨울 세일",
      labels: ["INBOX"],
    });
    await promotion(userId, "deals@c.example", { ageHours: 0.5 });
    await promotion(userId, "deals@d.example", { ageHours: 30 });
    await promotion(userId, "deals@e.example", { tier: "QUEUE" });

    expect(await shadowUser(userId, new Date())).toMatchObject({ would_move: 2 });
    expect(await shadowUser(userId, new Date())).toMatchObject({ would_move: 0 });

    const rows = await prisma.mailTidyShadow.findMany({ where: { userId } });
    expect(new Map(rows.map((row) => [row.emailId, row.evidence]))).toEqual(
      new Map([
        [promo, ["promotions_label"]],
        [marked, ["ad_marker"]],
      ]),
    );
    expect(await prisma.emailMessage.count({ where: { userId } })).toBe(5);
    expect(await prisma.mailActionItem.count({ where: { userId } })).toBe(0);
  });

  it("a sender the user wrote to stays, a mailto unsubscribe is not writing to it", async () => {
    const userId = await newUser();
    await promotion(userId, "friend_shop@a.example");
    const other = await promotion(userId, "deals@b.example");
    const sent = { userId, subject: "x", sentAt: new Date(), inbox: "primary" };
    await prisma.sentMessage.createMany({
      data: [
        { ...sent, gmailId: randomUUID(), to: "Shop <Friend_Shop@A.example>", origin: "user" },
        { ...sent, gmailId: randomUUID(), to: "deals@b.example", origin: "unsubscribe" },
      ],
    });
    await shadowUser(userId, new Date());
    const rows = await prisma.mailTidyShadow.findMany({ where: { userId } });
    expect(rows.map((row) => row.emailId)).toEqual([other]);
  });

  it("a sender whose mail the user moved up by hand stays", async () => {
    const userId = await newUser();
    const old = await promotion(userId, "deals@a.example", { ageHours: 100, tier: "QUEUE" });
    await prisma.attentionItem.updateMany({
      where: { userId, sourceId: old },
      data: { isManualOverride: true },
    });
    await promotion(userId, "deals@a.example");
    await shadowUser(userId, new Date());
    expect(await prisma.mailTidyShadow.count({ where: { userId } })).toBe(0);
  });
});
