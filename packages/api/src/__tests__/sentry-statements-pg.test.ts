/**
 * Real-Postgres proof that the error reporter leaves Prisma's prepared statements
 * alone: the same query is prepared once on a connection, not at every call.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { PrismaClient } from "@prisma/client";
import * as Sentry from "@sentry/node";
import { afterAll, describe, expect, it } from "vitest";
import { buildSentryInitOptions } from "../sentry.js";
import { initCapturingSentry, TEST_SENTRY_DSN } from "./helpers/sentry-capture.js";

const url = process.env.KLORN_TEST_PG_URL;

describe.skipIf(!url)("statements while errors are reported", () => {
  let client: PrismaClient | undefined;

  afterAll(async () => {
    await client?.$disconnect();
    await Sentry.close();
  });

  it.each([0, 1])("are prepared once with a trace rate of %d", async (rate) => {
    initCapturingSentry(buildSentryInitOptions(TEST_SENTRY_DSN, "production", rate));
    const one = new URL(url ?? "");
    one.searchParams.set("connection_limit", "1");
    client = new PrismaClient({ datasourceUrl: one.toString() });
    for (const id of ["a", "b", "c"]) {
      await client.user.findUnique({ where: { id }, select: { id: true } });
    }
    const kept = await client.$queryRaw<{ used: number }[]>`
      SELECT (generic_plans + custom_plans)::int AS "used" FROM pg_prepared_statements
      WHERE statement LIKE 'SELECT "public"."User"."id"%'`;
    expect(kept).toEqual([{ used: 3 }]);
    await client.$disconnect();
  });
});
