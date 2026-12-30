import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of LANE_BESIDE_V2's list: the filter inside the signals
// JSON finds only the owner's own differing mails, and rows stored before the
// comparison are left out. Skipped unless KLORN_TEST_PG_URL points at a database
// with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import { prisma } from "../db.js";
import { loadBesideList } from "../judge/v3/beside.js";

const describePg = url ? describe : describe.skip;
const users: string[] = [];

async function newUser(): Promise<string> {
  const email = `beside-${randomUUID()}@test.local`;
  const user = await prisma.user.create({ data: { email, name: "t" } });
  users.push(user.id);
  return user.id;
}

async function comparedMail(userId: string, beside: object | null): Promise<string> {
  const mail = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId: `g-${randomUUID()}`,
      from: "Dana <dana@acme.example>",
      to: "me@test.local",
      subject: "s",
      labels: [],
      receivedAt: new Date(),
    },
  });
  await prisma.attentionFacts.create({
    data: {
      userId,
      source: "EMAIL",
      sourceId: mail.id,
      factsVersion: 1,
      factsSource: "llm",
      extractedAt: new Date(),
      facts: {},
      certainFields: [],
      evidenceCheck: {},
      issues: [],
      signals: { spam: false, ...(beside && { beside }) },
    },
  });
  return mail.id;
}

describePg("LANE_BESIDE_V2 on Postgres", () => {
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("lists the owner's own differing mails only", async () => {
    const [owner, other] = [await newUser(), await newUser()];
    const mark = (v3: string) => ({
      v2: "QUEUE",
      v3,
      differs: v3 !== "QUEUE",
      version: "v3.7",
      ms: 9,
    });
    const differs = await comparedMail(owner, mark("PUSH"));
    await comparedMail(owner, mark("QUEUE"));
    await comparedMail(owner, null);
    await comparedMail(other, mark("INFO"));
    const { items, truncated } = await loadBesideList(owner);
    expect(items.map((i) => [i.emailId, i.v2, i.v3])).toEqual([[differs, "QUEUE", "PUSH"]]);
    expect(truncated).toBe(false);
  });
});
