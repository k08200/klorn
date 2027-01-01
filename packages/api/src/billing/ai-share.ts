/**
 * GET /api/usage/share: how much of this week's AI limit the account has used,
 * as the one bar in Settings → Plan & usage shows it, for every plan and all
 * kinds of AI work together. A share only: no tokens, no money, no limit
 * figure, and for a Klorn Teams seat nothing about anybody else
 * (team-cost-pool.ts).
 */

import { extraUsageOpenTo } from "../config.js";
import { prisma } from "../db.js";
import type { ProviderCredentials } from "../providers/index.js";
import { nextWeekStart } from "./ai-week.js";
import { type CostGateResult, readWeekStanding, type WeekStanding } from "./cost-guard.js";
import { EXTRA_USAGE_GRANT_CENTS, extraUsageOnSaleTo } from "./extra-usage.js";
import {
  canLimitOwnKey,
  type OwnKeyLimit,
  ownKeyLimitOf,
  ownKeyLimitSelect,
  readOwnKeyUse,
  useOf,
} from "./own-ai-limit.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface AiShare {
  /**
   * 0 to 100. 100 only once the limit is reached. Of the user's own limit when
   * they set one, else of the account's.
   */
  percent: number;
  /** When it starts afresh: next Monday 00:00 UTC. */
  resetsAt: string;
  /**
   * open: everything runs.
   * smaller_only: the strong models are used up; the smallest goes on answering.
   * own_limit: the limit the user set is reached; all but sorting waits.
   * paused_today: a lot was used today, so all but sorting waits until `resumesAt`.
   * sorting_only: what is left this week is kept for mail sorting.
   * used_up: nothing is left; mail is sorted by simple rules.
   */
  state: "open" | "smaller_only" | "own_limit" | "paused_today" | "sorting_only" | "used_up";
  /** Only with paused_today: next 00:00 UTC. */
  resumesAt: string | null;
  /** The user's own AI key is connected; what runs on it is not in `percent`. */
  ownKey: boolean;
  /** The share of the account's limit the user allows themselves; null = none set. */
  ownSharePercent: number | null;
  /** Null without an own key, or where its use is not measured. */
  ownKeyUse: OwnKeyShare | null;
  /** Bought extra usage; null = none left and none for sale to this account. */
  extra: ExtraShare | null;
}

/** Extra usage in percent of the account's own week: over 100 is more than one week. */
export interface ExtraShare {
  leftPercent: number;
  /** What one purchase adds. */
  packPercent: number;
  onSale: boolean;
}

/** How the user's own key stands against the limit its owner set for it. */
export interface OwnKeyShare {
  limit: OwnKeyLimit | null;
  /** Null while there is no limit to compare with. */
  percent: number | null;
}

function percentOf(used: number, limit: number): number {
  if (used <= 0) return 0;
  const share = Math.floor((used / limit) * 100);
  // Something used is never shown as nothing.
  return Math.min(100, Math.max(1, share));
}

function stateOf(
  ordinary: CostGateResult,
  sorting: CostGateResult,
  ownKeyAtLimit: boolean,
): AiShare["state"] {
  const own = ownKeyAtLimit || ordinary.ownLimitReached === true;
  // With nothing left even for sorting, that is what has to be said.
  if (own && (sorting.allowed || sorting.period === "day")) return "own_limit";
  if (ordinary.allowed) return "open";
  if (ordinary.period === "day") return "paused_today";
  return sorting.allowed || sorting.period === "day" ? "sorting_only" : "used_up";
}

function nextUtcMidnight(now: Date): Date {
  return new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS + DAY_MS);
}

function shownLimitCents(standing: WeekStanding): number {
  if (standing.ownSharePercent === null) return standing.limitCents;
  return Math.max(1, Math.floor((standing.limitCents * standing.ownSharePercent) / 100));
}

async function readOwnKeyShare(userId: string, now: Date): Promise<OwnKeyShare | null> {
  if (!canLimitOwnKey()) return null;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, ...ownKeyLimitSelect(userId) },
  });
  const limit = user ? ownKeyLimitOf(user) : null;
  if (!limit) return { limit: null, percent: null };
  return {
    limit,
    percent: percentOf(useOf(limit, await readOwnKeyUse(userId, now)), limit.amount),
  };
}

async function readExtraShare(
  userId: string,
  { extraCents, limitCents }: WeekStanding,
): Promise<ExtraShare | null> {
  const user = extraUsageOpenTo(userId)
    ? await prisma.user.findUnique({ where: { id: userId }, select: { plan: true } })
    : null;
  // The own plan is what may buy it. effective-tier: own plan
  const onSale = user !== null && extraUsageOnSaleTo(userId, user.plan);
  if (!onSale && extraCents <= 0) return null;
  const ofWeek = (cents: number) =>
    cents > 0 ? Math.max(1, Math.floor((cents / limitCents) * 100)) : 0;
  return {
    leftPercent: ofWeek(extraCents),
    packPercent: ofWeek(EXTRA_USAGE_GRANT_CENTS),
    onSale,
  };
}

/** Null while the weekly limit is not on for the user, or no limit applies. */
export async function readAiShare(
  userId: string,
  credentials: ProviderCredentials,
  now: Date = new Date(),
): Promise<AiShare | null> {
  const standing = await readWeekStanding(userId, now);
  if (!standing) return null;
  const ownKeyAtLimit = credentials.ownKeyAtLimit === true;
  const ownKey = Boolean(credentials.anthropicApiKey || credentials.geminiApiKey || ownKeyAtLimit);
  // A working own key goes on past Klorn's limits, so nothing is waiting.
  const ownKeyServes = ownKey && !ownKeyAtLimit && !credentials.ownKeyFailing;
  const state = ownKeyServes ? "open" : stateOf(standing.ordinary, standing.sorting, ownKeyAtLimit);
  return {
    percent: percentOf(standing.usedCents, shownLimitCents(standing)),
    resetsAt: nextWeekStart(now).toISOString(),
    state,
    resumesAt: state === "paused_today" ? nextUtcMidnight(now).toISOString() : null,
    ownKey,
    ownSharePercent: standing.ownSharePercent,
    ownKeyUse: ownKey ? await readOwnKeyShare(userId, now) : null,
    extra: await readExtraShare(userId, standing),
  };
}
