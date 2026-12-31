/**
 * The weekly tastes of the Free plan (plan-policy.ts): taken when the work begins,
 * given back when it did not come about.
 *
 * - The take is one conditional write, so two requests at the same moment cannot
 *   both have the last one.
 * - No count, no work: a database error is thrown, and the route answers 500.
 * - What did not come about is not counted: an answer of 400 or more, or one that
 *   cost nothing because it was already there (tasteNotUsed).
 */

import type { TasteKind, TasteUsedError, WeeklyTasteWire } from "@klorn/contract";
import type { FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db.js";
import { captureDbFailure } from "../report-db-failure.js";
import { nextWeekStart, utcDayKey, weekStart } from "./ai-week.js";
import { FREE_WEEKLY_TASTES, TASTE_KINDS } from "./plan-policy.js";
import { tasteUsedText } from "./taste-words.js";

const weekOf = (now: Date) => utcDayKey(weekStart(now));

/** Take one of this week's. False: they are used up. */
export async function takeTaste(
  userId: string,
  kind: TasteKind,
  now = new Date(),
): Promise<boolean> {
  const week = weekOf(now);
  const limit = FREE_WEEKLY_TASTES[kind];
  const taken = await prisma.$queryRaw<{ used: number }[]>`
    INSERT INTO "WeeklyTaste" ("userId", "week", "kind", "used")
    VALUES (${userId}, ${week}, ${kind}, 1)
    ON CONFLICT ("userId", "week", "kind")
    DO UPDATE SET "used" = "WeeklyTaste"."used" + 1 WHERE "WeeklyTaste"."used" < ${limit}
    RETURNING "used"`;
  // The first of a week clears the weeks before it.
  if (taken[0]?.used === 1) {
    await prisma.weeklyTaste.deleteMany({ where: { userId, week: { lt: week } } });
  }
  return taken.length > 0;
}

/** Never throws: what is not given back only counts for the rest of the week. */
export async function giveTasteBack(
  userId: string,
  kind: TasteKind,
  now = new Date(),
): Promise<void> {
  try {
    await prisma.weeklyTaste.updateMany({
      where: { userId, week: weekOf(now), kind, used: { gt: 0 } },
      data: { used: { decrement: 1 } },
    });
  } catch (err) {
    captureDbFailure("[WEEKLY-TASTE] not given back", err, {
      tags: { scope: "weekly-taste.give-back" },
      extra: { userId, kind },
    });
  }
}

/** Every taste with what was used of it this week. */
export async function tastesThisWeek(userId: string, now = new Date()): Promise<WeeklyTasteWire[]> {
  const rows = await prisma.weeklyTaste.findMany({
    where: { userId, week: weekOf(now) },
    select: { kind: true, used: true },
  });
  const used = new Map(rows.map((row) => [row.kind, row.used]));
  return TASTE_KINDS.map((kind) => {
    const limit = FREE_WEEKLY_TASTES[kind];
    return { kind, used: Math.min(used.get(kind) ?? 0, limit), limit };
  });
}

export function tasteUsedBody(kind: TasteKind, now = new Date()): TasteUsedError {
  return {
    error: tasteUsedText(kind, "en"),
    code: "WEEKLY_TASTE_USED",
    kind,
    limit: FREE_WEEKLY_TASTES[kind],
    resetsAt: nextWeekStart(now).toISOString(),
  };
}

const taken = new WeakMap<FastifyRequest, { userId: string; kind: TasteKind; at: Date }>();

/** A Free request that counts. */
export function countsAsTaste(request: FastifyRequest): boolean {
  return taken.has(request);
}

/** Take one for this request, or answer it. Given back by itself when the answer is a failure. */
export async function takeForRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  kind: TasteKind,
): Promise<boolean> {
  const at = new Date();
  if (!(await takeTaste(userId, kind, at))) {
    reply.code(403).send(tasteUsedBody(kind, at));
    return false;
  }
  taken.set(request, { userId, kind, at });
  reply.raw.once("finish", () => {
    if (reply.raw.statusCode >= 400) void tasteNotUsed(request);
  });
  return true;
}

/** Nothing was made for this request (it was there already, or it failed): do not count it. */
export async function tasteNotUsed(request: FastifyRequest): Promise<void> {
  const taste = taken.get(request);
  if (!taste) return;
  taken.delete(request);
  await giveTasteBack(taste.userId, taste.kind, taste.at);
}
