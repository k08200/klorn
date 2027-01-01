/**
 * The decision ledger counted by the database (judge/decision-metrics.ts), on a
 * real Postgres: the same numbers as from every row, in one row per thing said.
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
import {
  getDecisionMetrics,
  summarizeConfusion,
  summarizeDecisions,
  summarizeEngagementGrounding,
} from "../judge/decision-metrics.js";

const DAY_MS = 86_400_000;

describe.skipIf(!url)("decision metrics (Postgres)", () => {
  const users = [randomUUID(), randomUUID()];
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("gives the numbers every row gives, for this user, source and window only", async () => {
    for (const id of users) await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    const [userId, other] = users as [string, string];
    const outcomes = [null, "DISMISSED", "OVERRIDE:PUSH", "OVERRIDE:SILENT"];
    const rows = Array.from({ length: 240 }, (_, i) => ({
      shownTier: ["PUSH", "QUEUE", "SILENT"][i % 3] as string,
      outcome: outcomes[i % 4] ?? null,
      decidedBy: i % 5 ? "llm" : null,
      engagementKind: i % 7 ? null : "DIRECT",
    }));
    const label = (row: (typeof rows)[number], over: object = {}) => ({
      userId,
      source: "EMAIL" as const,
      sourceId: randomUUID(),
      features: {},
      judgedAt: new Date(Date.now() - DAY_MS),
      ...row,
      ...over,
    });
    const first = rows[0] as (typeof rows)[number];
    await prisma.decisionLabel.createMany({
      data: [
        ...rows.map((row) => label(row)),
        label(first, { userId: other }),
        label(first, { source: "GITHUB" }),
        label(first, { judgedAt: new Date(Date.now() - 91 * DAY_MS) }),
      ],
    });
    const query = vi.spyOn(prisma, "$queryRaw");
    const report = await getDecisionMetrics({ userId });
    const sent = (await query.mock.results[0]?.value) as unknown[];
    query.mockRestore();
    expect(report.overall).toEqual(summarizeDecisions(rows));
    expect(report.confusion).toEqual(summarizeConfusion(rows));
    expect(report.engagementGrounding).toEqual(summarizeEngagementGrounding(rows));
    expect(report.perUser).toEqual([expect.objectContaining({ userId, total: 240 })]);
    expect(sent.length).toBeLessThanOrEqual(3 * 4 * 2 * 2);
  });
});
