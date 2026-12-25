/**
 * What the key-free playground has spent today, against the daily budget
 * (DEMO_DAILY_BUDGET_CENTS), kept across restarts.
 *
 * Money is reserved before a sort and the unused part given back after it. The
 * sum lives in memory; what changed is added once a minute, and at shutdown, to
 * the day's row that already holds the daily counts (playground-daily-count.ts:
 * no new table). The database answers with the day's total, so a second
 * instance, or the old one during a deploy, is counted too.
 *
 * The first sort after a start reads the total once. Until that has worked,
 * free sorts are refused: Klorn pays for them, and an unknown total is not 0.
 * A crash loses at most a minute.
 */

import { logDbFailure } from "../report-db-failure.js";
import { PLAYGROUND_DAY_EVENT } from "./playground-daily-count.js";

/** Whole numbers only in the row: a millionth of a cent. */
const UNITS_PER_CENT = 1_000_000;
export const SPENT_KEY = "free_spentMicroCents";
const FLUSH_MS = 60_000;
/** A visitor does not wait longer than this for the first read. */
const LOAD_TIMEOUT_MS = 1_500;

interface Day {
  /** The day's total in the database, as last seen. */
  saved: number;
  /** What this process added (or gave back) and has not written yet. */
  unsaved: number;
  /** The part of it on its way to the database: still spent, not written twice. */
  writing: number;
}

let days = new Map<string, Day>();
let loading: { day: string; done: Promise<boolean> } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

const dayKey = (now: Date): string => now.toISOString().slice(0, 10);
const units = (cents: number): number => Math.round(cents * UNITS_PER_CENT);

function dayOf(key: string): Day {
  const day = days.get(key) ?? { saved: 0, unsaved: 0, writing: 0 };
  days.set(key, day);
  return day;
}

function change(key: string, by: number): void {
  dayOf(key).unsaved += by;
  timer ??= setTimeout(() => void flushDemoBudget(), FLUSH_MS).unref();
}

const totalOf = (rows: unknown): number => {
  const spent = Number((rows as Array<{ spent?: unknown }>)[0]?.spent ?? 0);
  return Number.isFinite(spent) && spent > 0 ? spent : 0;
};

async function load(key: string): Promise<boolean> {
  try {
    const { prisma } = await import("../db.js");
    const rows = await prisma.$queryRaw`
      SELECT ("meta" ->> ${SPENT_KEY}::text)::bigint AS "spent"
      FROM "AnalyticsEvent" WHERE "id" = ${`${PLAYGROUND_DAY_EVENT}:${key}`}`;
    const day = dayOf(key);
    day.saved = Math.max(day.saved, totalOf(rows));
    return true;
  } catch (err) {
    logDbFailure("[PLAYGROUND] today's spending not read", err);
    // The next sort asks again.
    if (loading?.day === key) loading = null;
    return false;
  }
}

/** Reads today's total once per start and day; false while it is unknown. Never throws; waits briefly. */
export async function loadDemoBudget(now = new Date()): Promise<boolean> {
  const key = dayKey(now);
  if (loading?.day !== key) loading = { day: key, done: load(key) };
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<boolean>((resolve) => {
    giveUp = setTimeout(() => resolve(false), LOAD_TIMEOUT_MS);
  });
  const known = await Promise.race([loading.done, waited]);
  clearTimeout(giveUp);
  return known;
}

/** Reserves money for one sort: the day charged, or null when the budget does not cover it. */
export function takeDemoBudget(
  costCents: number,
  budgetCents: number,
  now = new Date(),
): string | null {
  const key = dayKey(now);
  const { saved, unsaved, writing } = dayOf(key);
  if (saved + unsaved + writing + units(costCents) > units(budgetCents)) return null;
  change(key, units(costCents));
  return key;
}

/** Gives back what a sort did not use. */
export function returnDemoBudget(day: string, unusedCents: number): void {
  if (days.has(day)) change(day, -units(unusedCents));
}

/** Adds what changed to the day's row. A failed write is kept for the next one. */
export async function flushDemoBudget(now = new Date()): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const today = dayKey(now);
  for (const [key, day] of [...days]) {
    const amount = day.unsaved;
    day.unsaved = 0;
    day.writing += amount;
    try {
      if (amount !== 0) {
        const { prisma } = await import("../db.js");
        // One statement, so two writers cannot lose each other's amounts.
        const rows = await prisma.$queryRaw`
          INSERT INTO "AnalyticsEvent" ("id", "event", "meta", "createdAt")
          VALUES (${`${PLAYGROUND_DAY_EVENT}:${key}`}, ${PLAYGROUND_DAY_EVENT},
                  jsonb_build_object(${SPENT_KEY}::text, ${amount}::bigint), ${key}::timestamp)
          ON CONFLICT ("id") DO UPDATE SET "meta" =
            COALESCE("AnalyticsEvent"."meta", '{}'::jsonb) || jsonb_build_object(
              ${SPENT_KEY}::text,
              COALESCE(("AnalyticsEvent"."meta" ->> ${SPENT_KEY}::text)::bigint, 0)
                + ${amount}::bigint)
          RETURNING ("meta" ->> ${SPENT_KEY}::text)::bigint AS "spent"`;
        day.saved = totalOf(rows);
      }
      day.writing -= amount;
      if (key < today && day.unsaved === 0) days.delete(key);
    } catch (err) {
      logDbFailure("[PLAYGROUND] today's spending not written", err);
      day.writing -= amount;
      day.unsaved += amount;
      if (key < today) days.delete(key);
      else timer ??= setTimeout(() => void flushDemoBudget(), FLUSH_MS).unref();
    }
  }
}

/** Test seam: a fresh process. */
export function _resetDemoBudget(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  loading = null;
  days = new Map();
}
