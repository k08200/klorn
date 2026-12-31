/**
 * The aggregate-only reads behind the LLM unit-economics report
 * (llm-unit-economics.ts). Every statement groups in the database and returns
 * per-feature / per-plan figures: no user id, no row of LlmUsageLog and no
 * mail text leaves Postgres. scripts/sql/llm-unit-economics.sql is the same
 * SQL for a read-only run by hand; a test keeps the shared pieces identical.
 */

import { Prisma } from "@prisma/client";
import { llmUnitCostAlertCents } from "../config.js";
import { prisma } from "../db.js";
import {
  buildUnitEconomicsReport,
  type FeaturePlanRow,
  type FeatureUnitRow,
  type PlanDayRow,
  type PlanWindowRow,
  type UnitEconomicsReport,
} from "./llm-unit-economics.js";

/**
 * The plan a call is charged to: the snapshot taken at call time
 * (LlmUsageLog.billingPlan) and, for rows written before it or while the flag
 * was off, the user's plan now, labelled the way billing-plan.ts labels it.
 */
export const PLAN_EXPR = `COALESCE(l."billingPlan", CASE
      WHEN u."role" = 'ADMIN' THEN 'ADMIN'
      WHEN u."plan" = 'PRO' AND u."subscriptionStatus" = 'trialing' THEN 'PRO_TRIAL'
      WHEN u."plan" IN ('PRO', 'MAX', 'TEAM', 'ENTERPRISE') THEN u."plan"::text
      ELSE 'FREE'
    END)`;

/** Klorn-paid, priced calls made for a user: what a user-day costs Klorn. */
export const USER_CALL_FILTER = `l."userId" IS NOT NULL
      AND l."ownedByUser" = false
      AND l."usageMissing" = false`;

export const FEATURE_EXPR = `COALESCE(l."feature", '(unattributed)')`;

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_WINDOW_DAYS = 90;

/** [since, until): the last `days` complete UTC days, ending at today's midnight. */
export function completeUtcDays(days: number, now: Date): { since: Date; until: Date } {
  const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { since: new Date(until.getTime() - days * DAY_MS), until };
}

const n = (v: bigint | number | null): number => (v === null ? 0 : Number(v));

/** One row per Klorn-paid call in the window, with its feature, plan and UTC day. */
function baseCte(since: Date, until: Date): Prisma.Sql {
  return Prisma.sql`base AS (
    SELECT l."userId" AS uid,
      ${Prisma.raw(FEATURE_EXPR)} AS feature,
      ${Prisma.raw(PLAN_EXPR)} AS plan,
      date_trunc('day', l."createdAt") AS day,
      l."costMicroCents" AS cost
    FROM "LlmUsageLog" l
    JOIN "User" u ON u."id" = l."userId"
    WHERE l."createdAt" >= ${since} AND l."createdAt" < ${until}
      AND ${Prisma.raw(USER_CALL_FILTER)}
  )`;
}

type Stats = { p50: bigint | null; p90: bigint | null; mx: bigint | null };

async function featurePlans(since: Date, until: Date): Promise<FeaturePlanRow[]> {
  const rows = await prisma.$queryRaw<
    Array<
      Stats & {
        feature: string;
        plan: string;
        ud: bigint;
        users: bigint;
        calls: bigint;
        cost: bigint;
      }
    >
  >`WITH ${baseCte(since, until)},
    fud AS (
      SELECT feature, plan, uid, day, SUM(cost)::bigint AS c, COUNT(*)::bigint AS k
      FROM base GROUP BY feature, plan, uid, day
    )
    SELECT feature, plan, COUNT(*)::bigint AS ud, COUNT(DISTINCT uid)::bigint AS users,
      SUM(k)::bigint AS calls, SUM(c)::bigint AS cost,
      percentile_disc(0.5) WITHIN GROUP (ORDER BY c) AS p50,
      percentile_disc(0.9) WITHIN GROUP (ORDER BY c) AS p90,
      MAX(c) AS mx
    FROM fud GROUP BY feature, plan`;
  return rows.map((r) => ({
    feature: r.feature,
    plan: r.plan,
    userDays: n(r.ud),
    users: n(r.users),
    calls: n(r.calls),
    costMicroCents: n(r.cost),
    p50MicroCents: n(r.p50),
    p90MicroCents: n(r.p90),
    maxMicroCents: n(r.mx),
  }));
}

async function planDays(since: Date, until: Date): Promise<PlanDayRow[]> {
  const rows = await prisma.$queryRaw<
    Array<Stats & { plan: string; ud: bigint; users: bigint; calls: bigint; cost: bigint }>
  >`WITH ${baseCte(since, until)},
    ud AS (
      SELECT plan, uid, day, SUM(cost)::bigint AS c, COUNT(*)::bigint AS k
      FROM base GROUP BY plan, uid, day
    )
    SELECT plan, COUNT(*)::bigint AS ud, COUNT(DISTINCT uid)::bigint AS users,
      SUM(k)::bigint AS calls, SUM(c)::bigint AS cost,
      percentile_disc(0.5) WITHIN GROUP (ORDER BY c) AS p50,
      percentile_disc(0.9) WITHIN GROUP (ORDER BY c) AS p90,
      MAX(c) AS mx
    FROM ud GROUP BY plan`;
  return rows.map((r) => ({
    plan: r.plan,
    userDays: n(r.ud),
    users: n(r.users),
    calls: n(r.calls),
    costMicroCents: n(r.cost),
    p50MicroCents: n(r.p50),
    p90MicroCents: n(r.p90),
    maxMicroCents: n(r.mx),
  }));
}

async function planWindows(since: Date, until: Date): Promise<PlanWindowRow[]> {
  const rows = await prisma.$queryRaw<Array<Stats & { plan: string; users: bigint; cost: bigint }>>`
    WITH ${baseCte(since, until)},
    uw AS (SELECT plan, uid, SUM(cost)::bigint AS c FROM base GROUP BY plan, uid)
    SELECT plan, COUNT(*)::bigint AS users, SUM(c)::bigint AS cost,
      percentile_disc(0.5) WITHIN GROUP (ORDER BY c) AS p50,
      percentile_disc(0.9) WITHIN GROUP (ORDER BY c) AS p90,
      MAX(c) AS mx
    FROM uw GROUP BY plan`;
  return rows.map((r) => ({
    plan: r.plan,
    users: n(r.users),
    costMicroCents: n(r.cost),
    p50MicroCents: n(r.p50),
    p90MicroCents: n(r.p90),
    maxMicroCents: n(r.mx),
  }));
}

async function featureUnits(since: Date, until: Date): Promise<FeatureUnitRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      feature: string;
      calls: bigint;
      priced: bigint;
      pcost: bigint | null;
      kcost: bigint | null;
    }>
  >`SELECT ${Prisma.raw(FEATURE_EXPR)} AS feature,
      COUNT(*)::bigint AS calls,
      COUNT(*) FILTER (WHERE NOT l."usageMissing")::bigint AS priced,
      SUM(l."costMicroCents") FILTER (WHERE NOT l."usageMissing")::bigint AS pcost,
      SUM(l."costMicroCents") FILTER (WHERE NOT l."ownedByUser")::bigint AS kcost
    FROM "LlmUsageLog" l
    WHERE l."createdAt" >= ${since} AND l."createdAt" < ${until}
    GROUP BY 1`;
  return rows.map((r) => ({
    feature: r.feature,
    calls: n(r.calls),
    pricedCalls: n(r.priced),
    pricedCostMicroCents: n(r.pcost),
    klornCostMicroCents: n(r.kcost),
  }));
}

/** The report over the last `days` complete UTC days. Aggregates only. */
export async function loadUnitEconomicsReport(
  days: number,
  now: Date = new Date(),
): Promise<UnitEconomicsReport> {
  const { since, until } = completeUtcDays(days, now);
  const [fp, pd, pw, fu] = await Promise.all([
    featurePlans(since, until),
    planDays(since, until),
    planWindows(since, until),
    featureUnits(since, until),
  ]);
  return buildUnitEconomicsReport({
    window: { days, since: since.toISOString(), until: until.toISOString() },
    featurePlans: fp,
    planDays: pd,
    planWindows: pw,
    featureUnits: fu,
    alertCentsPerUserDay: llmUnitCostAlertCents(),
  });
}
