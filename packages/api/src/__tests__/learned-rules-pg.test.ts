/** From a person's corrections to the lane of a sender nobody has seen, in a real database. */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const createCompletion = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", async (original) => ({
  ...(await original<typeof import("../llm/openai.js")>()),
  createCompletion,
}));

import { prisma } from "../db.js";
import { overrideAttentionTier } from "../judge/attention-override.js";
import { buildJudgeContext } from "../judge/judge-context.js";
import { judgeEmail } from "../judge/poc-judge.js";
import type { Tier } from "../judge/tiers.js";
import { recomputeLearnedRules } from "../learning/learned-rule-store.js";

describe.skipIf(!url)("learned rules, end to end (Postgres)", () => {
  let userId = "";
  beforeEach(async () => {
    userId = randomUUID();
    createCompletion.mockReset().mockRejectedValue(new Error("the model is not asked"));
    await prisma.user.create({ data: { id: userId, email: `${userId}@test.example` } });
  });
  afterEach(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
  });
  afterAll(() => prisma.$disconnect());

  async function moved(from: string, tier: Tier) {
    const mail = await prisma.emailMessage.create({
      data: {
        userId,
        gmailId: randomUUID(),
        threadId: randomUUID(),
        from,
        to: "me@home.example",
        subject: "Notes of the week",
        labels: ["INBOX"],
        receivedAt: new Date(),
      },
    });
    const item = await prisma.attentionItem.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId: mail.id,
        type: "DECISION",
        title: "x",
        tier: "QUEUE",
      },
    });
    await overrideAttentionTier(userId, item.id, tier);
  }
  const rules = () => prisma.learnedRule.findMany({ where: { userId, pattern: "sender-domain" } });
  const mail = { from: "New <new@notes.example>", subject: "A word", labels: ["INBOX"] } as never;
  const judged = async () =>
    judgeEmail(
      mail,
      userId,
      await buildJudgeContext(userId, { from: "New <new@notes.example>" } as never),
    );

  it("acts for a new sender of the house, and stops at the first objection", async () => {
    for (const who of ["a", "b", "c"]) await moved(`${who}@notes.example`, "INFO");
    await recomputeLearnedRules(userId);
    expect(await rules()).toMatchObject([
      { value: "notes.example", tier: "INFO", status: "APPLIED" },
    ]);
    expect(await judged()).toMatchObject({ tier: "INFO", source: "learned-rule" });
    expect(createCompletion).not.toHaveBeenCalled();
    // Learning twice changes nothing.
    await recomputeLearnedRules(userId);
    expect((await rules())[0]?.status).toBe("APPLIED");

    await moved("d@notes.example", "QUEUE");
    await recomputeLearnedRules(userId);
    expect((await rules())[0]?.status).toBe("DISMISSED");
    expect((await judged()).source).not.toBe("learned-rule");
  });

  it("learns for one person only", async () => {
    for (const who of ["a", "b", "c"]) await moved(`${who}@notes.example`, "INFO");
    await recomputeLearnedRules(userId);
    const other = randomUUID();
    await prisma.user.create({ data: { id: other, email: `${other}@test.example` } });
    const context = await buildJudgeContext(other, { from: "New <new@notes.example>" } as never);
    expect(context.learnedRules).toEqual([]);
    await prisma.user.delete({ where: { id: other } });
  });
});
