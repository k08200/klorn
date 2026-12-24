/**
 * Real-Postgres proof of auto-tidy (mail/auto-tidy.ts, auto-tidy-codes.ts): the
 * queries find the mail and what protects it, a moved mail leaves its row and
 * keeps its ledger note, and nothing is moved twice. The provider and the model
 * call are faked.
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
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: async () => null }));
vi.mock("../llm/openai.js", async (original) => ({
  ...(await original<typeof import("../llm/openai.js")>()),
  createCompletion: async () => ({
    choices: [{ message: { content: '{"topic":"shopping","sure":true}' } }],
  }),
}));
vi.mock("../mail/mail-action-runners.js", async (original) => ({
  ...(await original<typeof import("../mail/mail-action-runners.js")>()),
  runProviderStep: async (_userId: string, _step: string, targets: { emailId: string }[]) =>
    new Map(targets.map((target) => [target.emailId, { ok: true }])),
}));

import { prisma } from "../db.js";
import { tidyPromotions } from "../mail/auto-tidy.js";
import { tidyCodes } from "../mail/auto-tidy-codes.js";
import { tidyOverview } from "../mail/auto-tidy-review.js";
import { setTidySettings } from "../mail/auto-tidy-settings.js";

const describePg = url ? describe : describe.skip;
const createdUsers: string[] = [];
const HOUR = 3_600_000;
const SINCE = new Date(0);
const sweep = (userId: string) => tidyPromotions(userId, SINCE, new Date());
const left = async (userId: string) =>
  (await prisma.emailMessage.findMany({ where: { userId } })).map((mail) => mail.id).sort();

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
    await promotion(userId, "deals@a.example");
    await promotion(userId, "ad@b.example", { subject: "(광고) 겨울 세일", labels: ["INBOX"] });
    const stays = [
      await promotion(userId, "deals@c.example", { ageHours: 0.5 }),
      await promotion(userId, "deals@d.example", { ageHours: 30 }),
      await promotion(userId, "deals@e.example", { tier: "QUEUE" }),
    ].sort();

    expect(await sweep(userId)).toBe(2);
    expect(await sweep(userId)).toBe(0);
    expect(await left(userId)).toEqual(stays);

    const items = await prisma.mailActionItem.findMany({
      where: { userId },
      include: { batch: true },
      orderBy: { senderAddress: "asc" },
    });
    expect(items.map((item) => [item.senderAddress, item.reason, item.status])).toEqual([
      ["ad@b.example", "promotion", "DONE"],
      ["deals@a.example", "promotion", "DONE"],
    ]);
    expect(items[1]).toMatchObject({
      senderName: "Shop",
      subject: "Winter sale",
      batch: { source: "AUTOMATION", action: "trash", status: "DONE", requested: 1 },
    });
    const overview = await tidyOverview(userId);
    expect(overview.moved).toHaveLength(2);
    expect(overview.movedLastDay).toBe(2);
    expect(overview.senders).toHaveLength(2);
  });

  it("an answer applies from the next mail, and a question carries the sender's count", async () => {
    const userId = await newUser();
    await setTidySettings(userId, { promotions: true });
    await promotion(userId, "research@a.example");
    const { id } = await prisma.mailTidySender.create({
      data: { userId, address: "research@a.example", topic: "finance" },
    });
    expect(await sweep(userId)).toBe(0);
    expect((await tidyOverview(userId)).questions).toMatchObject([
      { id, count: 1, subjects: ["Winter sale"] },
    ]);
    const choose = (hoursAgo: number) =>
      prisma.mailTidySender.update({
        where: { id },
        data: { choice: "DELETE", choiceAt: new Date(Date.now() - hoursAgo * HOUR) },
      });
    await choose(1);
    expect(await sweep(userId)).toBe(0);
    await choose(3);
    expect(await sweep(userId)).toBe(1);
  });

  it("an expired code goes, and a newer one waits", async () => {
    const userId = await newUser();
    const subject = "Your verification code: 123456";
    await promotion(userId, "login@a.example", { subject, labels: ["INBOX"], ageHours: 0.5 });
    const fresh = await promotion(userId, "login@a.example", {
      subject,
      labels: ["INBOX"],
      ageHours: 0.1,
    });
    expect(await tidyCodes(userId, SINCE, new Date())).toBe(1);
    expect(await left(userId)).toEqual([fresh]);
  });

  it("a sender the user wrote to stays, a mailto unsubscribe is not writing to it", async () => {
    const userId = await newUser();
    const friend = await promotion(userId, "friend_shop@a.example");
    await promotion(userId, "deals@b.example");
    const sent = { userId, subject: "x", sentAt: new Date(), inbox: "primary" };
    await prisma.sentMessage.createMany({
      data: [
        { ...sent, gmailId: randomUUID(), to: "Shop <Friend_Shop@A.example>", origin: "user" },
        { ...sent, gmailId: randomUUID(), to: "deals@b.example", origin: "unsubscribe" },
      ],
    });
    expect(await sweep(userId)).toBe(1);
    expect(await left(userId)).toEqual([friend]);
  });

  it("a sender whose mail the user moved up by hand stays", async () => {
    const userId = await newUser();
    const old = await promotion(userId, "deals@a.example", { ageHours: 100, tier: "QUEUE" });
    await prisma.attentionItem.updateMany({
      where: { userId, sourceId: old },
      data: { isManualOverride: true },
    });
    await promotion(userId, "deals@a.example");
    expect(await sweep(userId)).toBe(0);
  });
});
