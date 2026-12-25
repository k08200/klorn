/**
 * How many times the public playground is used, per UTC day and outcome.
 *
 * Numbers only: no email text, no address, no key, and no time of a single
 * try. One AnalyticsEvent row per day holds the counts in `meta`, so there is
 * no new table. Tries are added up in memory and written at most once a
 * minute, so a flood of requests cannot become a flood of writes. A crash
 * loses at most that minute; a normal shutdown writes what is left (index.ts).
 *
 * The event name is deliberately not in ANALYTICS_EVENTS: that list is what a
 * client may post.
 *
 * Read it with:
 *   SELECT left("createdAt"::text, 10) AS day, meta FROM "AnalyticsEvent"
 *   WHERE event = 'playground_day' ORDER BY "createdAt" DESC;
 */

import { logDbFailure } from "../report-db-failure.js";

export const PLAYGROUND_DAY_EVENT = "playground_day";
const FLUSH_MS = 60_000;

/** `free`: Klorn's account paid. `ownKey`: the visitor's own provider key. */
type Path = "free" | "ownKey";
type Outcome = "sorted" | "failed" | "visitorLimit" | "budgetSpent";

/** Counts not yet written, by day and then by "<path>_<outcome>". */
let pending = new Map<string, Map<string, number>>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** What a classify answer was, or null when it was not a try (a bad form, the demo switched off). */
export function playgroundOutcome(status: number, payload: unknown): Outcome | null {
  if (status === 200) return "sorted";
  if (status >= 500) return "failed";
  const code = (payload as { error?: unknown } | null)?.error;
  if (code === "demo_rate_limited") return "visitorLimit";
  if (code === "demo_budget_exhausted") return "budgetSpent";
  return null;
}

/** Adds one try. Never waits and never throws. */
export function countPlaygroundTry(path: Path, outcome: Outcome, now = new Date()): void {
  const day = now.toISOString().slice(0, 10);
  const key = `${path}_${outcome}`;
  const counts = pending.get(day) ?? new Map<string, number>();
  counts.set(key, (counts.get(key) ?? 0) + 1);
  pending.set(day, counts);
  timer ??= setTimeout(() => void flushPlaygroundCounts(), FLUSH_MS).unref();
}

/** Writes the waiting counts. A failed write is logged and those counts are dropped. */
export async function flushPlaygroundCounts(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const batch = pending;
  pending = new Map();
  if (batch.size === 0) return;
  try {
    // Loaded here so the route itself needs no database.
    const { prisma } = await import("../db.js");
    for (const [day, counts] of batch) {
      for (const [key, n] of counts) {
        // One statement, so two writers cannot lose each other's counts.
        await prisma.$executeRaw`
          INSERT INTO "AnalyticsEvent" ("id", "event", "meta", "createdAt")
          VALUES (${`${PLAYGROUND_DAY_EVENT}:${day}`}, ${PLAYGROUND_DAY_EVENT},
                  jsonb_build_object(${key}::text, ${n}::int), ${day}::timestamp)
          ON CONFLICT ("id") DO UPDATE SET "meta" =
            COALESCE("AnalyticsEvent"."meta", '{}'::jsonb) || jsonb_build_object(
              ${key}::text,
              COALESCE(("AnalyticsEvent"."meta" ->> ${key}::text)::int, 0) + ${n}::int)`;
      }
    }
  } catch (err) {
    logDbFailure("[PLAYGROUND] daily count not written", err);
  }
}
