/**
 * The weekly AI limit a user sets for themselves, always lower than what they
 * have: a share of the account's limit, or, for their own AI key, dollars or
 * tokens a week. In force while AI_WEEKLY_LIMIT_ENABLED is on.
 *
 * When it is reached, chat, summaries and drafts wait until Monday or until the
 * user changes it. Mail sorting goes on in Klorn's recommended sorting model
 * (openai.ts economyModel) within the account's own limit, on Klorn's key: the
 * user's key is not used past what its owner allowed.
 *
 * Use of the user's own key is measured in LlmUsageLog (ownedByUser rows), so
 * with LLM_USAGE_LOG_DISABLED a limit on it could never be reached and is not
 * offered.
 */

import { aiWeeklyLimitOpenTo, LLM_USAGE_LOG_DISABLED } from "../config.js";
import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { weekStart } from "./ai-week.js";

const MICRO_CENTS_PER_CENT = 10_000;
/** How long one reading of the week's use serves: it is asked before every call. */
const USED_TTL_MS = 30_000;
const CACHE_MAX = 5_000;

/** The bounds the database keeps too (migration 20261231060000_own_ai_limit). */
export const OWN_LIMIT_BOUNDS = {
  sharePercent: { min: 1, max: 99 },
  usd: { min: 1, max: 100_000 },
  tokens: { min: 1_000, max: 1_000_000_000 },
} as const;

export type OwnKeyUnit = "usd" | "tokens";

/** `amount` is US cents for "usd", tokens for "tokens". */
export interface OwnKeyLimit {
  unit: OwnKeyUnit;
  amount: number;
}

export interface OwnKeyColumns {
  aiOwnKeyWeeklyCents?: number | null;
  aiOwnKeyWeeklyTokens?: number | null;
}

/** The columns to add to a user select; none while the limits are off for them. */
export function ownKeyLimitSelect(userId: string) {
  return aiWeeklyLimitOpenTo(userId)
    ? { aiOwnKeyWeeklyCents: true as const, aiOwnKeyWeeklyTokens: true as const }
    : {};
}

export function ownKeyLimitOf(user: OwnKeyColumns): OwnKeyLimit | null {
  if (user.aiOwnKeyWeeklyCents != null) return { unit: "usd", amount: user.aiOwnKeyWeeklyCents };
  if (user.aiOwnKeyWeeklyTokens != null) {
    return { unit: "tokens", amount: user.aiOwnKeyWeeklyTokens };
  }
  return null;
}

export function canLimitOwnKey(): boolean {
  return !LLM_USAGE_LOG_DISABLED;
}

interface OwnKeyUse {
  cents: number;
  tokens: number;
}

const used = new Map<string, { week: number; until: number; use: OwnKeyUse }>();

/** What the user's own key has served this week. */
export async function readOwnKeyUse(userId: string, now: Date = new Date()): Promise<OwnKeyUse> {
  const since = weekStart(now);
  const cached = used.get(userId);
  if (cached && cached.week === since.getTime() && now.getTime() < cached.until) return cached.use;
  const sum = await prisma.llmUsageLog.aggregate({
    where: { userId, ownedByUser: true, createdAt: { gte: since } },
    _sum: { costMicroCents: true, totalTokens: true },
  });
  const use = {
    cents: (sum._sum.costMicroCents ?? 0) / MICRO_CENTS_PER_CENT,
    tokens: sum._sum.totalTokens ?? 0,
  };
  if (used.size >= CACHE_MAX) used.clear();
  used.set(userId, { week: since.getTime(), until: now.getTime() + USED_TTL_MS, use });
  return use;
}

export function useOf(limit: OwnKeyLimit, use: OwnKeyUse): number {
  return limit.unit === "usd" ? use.cents : use.tokens;
}

/**
 * Whether the user's own key has done as much this week as they allow. A failed
 * read says yes: the key's owner pays for a wrong no, while a wrong yes only
 * makes chat wait until the next reading.
 */
export async function ownKeyLimitReached(userId: string, user: OwnKeyColumns): Promise<boolean> {
  const limit = ownKeyLimitOf(user);
  if (!limit || !canLimitOwnKey() || !aiWeeklyLimitOpenTo(userId)) return false;
  try {
    return useOf(limit, await readOwnKeyUse(userId)) >= limit.amount;
  } catch (err) {
    logDbFailure("[own-ai-limit] own-key use not read, holding the key back", err, {
      ids: { userId },
    });
    captureDbFailure("[own-ai-limit] own-key use not read, holding the key back", err, {
      tags: { scope: "own-ai-limit.own-key-use" },
      extra: { userId },
    });
    return true;
  }
}

/** What PATCH /api/usage/limit may change; an absent field stays as it is. */
export interface OwnLimitChange {
  sharePercent?: number | null;
  ownKey?: OwnKeyLimit | null;
}

/** Stores a change whose bounds the route's schema has checked. */
export async function setOwnAiLimit(userId: string, change: OwnLimitChange): Promise<void> {
  const { sharePercent, ownKey } = change;
  await prisma.user.update({
    where: { id: userId },
    data: {
      ...(sharePercent === undefined ? {} : { aiOwnSharePercent: sharePercent }),
      ...(ownKey === undefined
        ? {}
        : {
            aiOwnKeyWeeklyCents: ownKey?.unit === "usd" ? ownKey.amount : null,
            aiOwnKeyWeeklyTokens: ownKey?.unit === "tokens" ? ownKey.amount : null,
          }),
    },
    select: { id: true },
  });
}

/** Test seam: forget every reading. */
export function __resetOwnKeyUseForTest(): void {
  used.clear();
}
