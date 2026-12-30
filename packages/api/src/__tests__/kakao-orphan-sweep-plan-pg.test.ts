/**
 * The KakaoTalk orphan sweep (kakao-import/commitments.ts
 * sweepOrphanKakaoCommitments) runs every 10 minutes whatever
 * KAKAO_IMPORT_ENABLED says. Its first query groups the Kakao commitments of
 * every user by thread. Commitment's other indexes all lead with userId, so
 * without one on (sourceType, threadId) that query read the whole table, every
 * user's mail commitments included, on every run.
 *
 * Planner check against real Postgres: with sequential scans priced out, the
 * sweep's filter must be answered by an index condition on sourceType, not by
 * a filter over every row. The table is filled first and rolled back after: on
 * an empty one every index costs the same, and the planner may pick any.
 */

import { describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import { prisma } from "../db.js";

const describePg = url ? describe : describe.skip;

/** 5,000 mail commitments and 5 from KakaoTalk, spread over 50 users. */
const FILL = `
  INSERT INTO "Commitment" ("id", "userId", "threadId", "sourceType", "title", "updatedAt")
  SELECT 'plan-' || n, 'plan-user-' || n % 50,
    CASE WHEN n <= 5 THEN 'kakao-import:' ELSE 'thread-' END || n,
    (CASE WHEN n <= 5 THEN 'KAKAO' ELSE 'EMAIL' END)::"CommitmentSource", 'x', now()
  FROM generate_series(1, 5005) AS n`;

class RollBack extends Error {}

/** The WHERE of the sweep's groupBy, as Prisma sends it. */
const SWEEP_QUERY = `
  SELECT "userId", "threadId" FROM "Commitment"
  WHERE "sourceType" = CAST('KAKAO'::text AS "CommitmentSource")
    AND "threadId"::text LIKE 'kakao-import:%'
  GROUP BY "userId", "threadId"`;

describePg("the Kakao orphan sweep's commitment scan", () => {
  it("is an index lookup on sourceType, not a pass over every commitment", async () => {
    let plan: Array<{ "QUERY PLAN": string }> = [];
    await prisma
      .$transaction(async (tx) => {
        // The rows need no real users.
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
        await tx.$executeRawUnsafe(FILL);
        await tx.$executeRawUnsafe('ANALYZE "Commitment"');
        await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
        plan = await tx.$queryRawUnsafe(`EXPLAIN ${SWEEP_QUERY}`);
        throw new RollBack();
      })
      .catch((err) => {
        if (!(err instanceof RollBack)) throw err;
      });
    const text = plan.map((row) => row["QUERY PLAN"]).join("\n");
    expect(text).toMatch(/Index Cond: .*"sourceType"/);
    expect(text).not.toContain('Seq Scan on "Commitment"');
  });
});
