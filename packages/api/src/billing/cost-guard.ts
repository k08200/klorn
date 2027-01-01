/**
 * Per-user daily LLM cost gate.
 *
 * Wraps every paid LLM call. Reads the `LlmCostLedger` row for today,
 * compares against `DAILY_COST_CAP_CENTS`, and blocks the call once the
 * cap is exceeded. Successful calls increment the ledger.
 *
 * The previous code path only logged `estimateModelCostUsd()` — no hard
 * stop. A single runaway agent loop could rack up real money. With this
 * gate the worst case is one over-the-cap call (the one that crosses the
 * threshold), then every subsequent call short-circuits.
 *
 * With AI_WEEKLY_LIMIT_ENABLED the account's limit runs for a week (ai-week.ts)
 * and the daily figure is only the brake under it; an account's own limit
 * (account-ai-limit.ts) is read before the plan's. Off, everything here is per
 * day and by plan, as before.
 *
 * Free models (cost = 0) still flow through here so we record the
 * `callCount` and `lastModel` for visibility, but they never trip the cap.
 */

import {
  aiWeeklyLimitOpenTo,
  DAILY_COST_CAP_CENTS,
  FREE_DAILY_COST_CAP_CENTS,
  FREE_WEEKLY_COST_CAP_CENTS,
  GLOBAL_DAILY_COST_CAP_CENTS,
  PAYWALL_ENABLED,
  PLAN_WEEKLY_CENTS,
  planDayBrakeCents,
  plansV2OpenTo,
  TRIAL_DAILY_COST_CAP_CENTS,
  teamsOpenTo,
  WEEKLY_COST_CAP_CENTS,
  WEEKLY_LIMIT_DAY_FACTOR,
} from "../config.js";
import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { DAYS_IN_WEEK, utcDayKey, weekStart } from "./ai-week.js";
import { notifyCostCapTrip } from "./cost-trip-alert.js";
import { takeExtraUsage, usableExtraCents } from "./extra-usage.js";
import { globalDailyCapCents } from "./global-cost-ceiling.js";
import { runningTrialEnd } from "./pro-trial.js";
import { sortingShareCents } from "./sorting-share.js";
import { isEntitled } from "./stripe.js";
import { teamPoolCapCents } from "./team-cost-pool.js";

export interface CostGateResult {
  allowed: boolean;
  remainingCents: number;
  usedCents: number;
  capCents: number;
  /**
   * True when the FREE-tier cap (paywall on, non-entitled user) is the cap in
   * force. Callers use it to pick the upgrade nudge over the BYOK nudge when
   * the gate blocks. Never true on the fail-open path (full cap applies there).
   */
  freeCapApplied?: boolean;
  /** Which limit the figures above are of, and which one refused the call. */
  period?: LimitPeriod;
  /**
   * The week's use has reached the limit the user set for themselves
   * (own-ai-limit.ts). Ordinary calls are refused; sorting may go on, cheaply.
   */
  ownLimitReached?: boolean;
  /** Only the share kept for sorting is left: sorting goes on, in the simplest model. */
  sortingShareOnly?: boolean;
  /** True when the cap in force is that of the trial of Pro (billing/pro-trial.ts). */
  trialCapApplied?: boolean;
  reason?: string;
}

/** "week" only while AI_WEEKLY_LIMIT_ENABLED is open to the user. */
export type LimitPeriod = "day" | "week";

interface ResolvedCap {
  /** The day's cap; 0 disables the gate. */
  capCents: number;
  /** The week's limit; 0 = the day's cap is the only limit. */
  weekCents: number;
  freeCapApplied: boolean;
  /** The week's limit is the account's own (account-ai-limit.ts), not a plan's. */
  accountLimit?: boolean;
  /** The share of the week's limit the user allows themselves (own-ai-limit.ts). */
  ownSharePercent?: number | null;
  /** Extra usage the account bought and has left (extra-usage.ts), in cents. */
  extraCents?: number;
  trialCapApplied?: boolean;
}

/**
 * The daily cap in force for a user: their own plan's cap, raised to what the
 * Klorn Teams pool has left when they hold a paid seat (team-cost-pool.ts).
 * The higher of the two wins, so a seat never lowers anyone's cap, and a
 * disabled gate (cap 0) stays disabled. While TEAMS_ENABLED is closed to the
 * user this is ownPlanCapCents exactly, with no extra lookup.
 */
async function resolveCapCents(userId: string): Promise<ResolvedCap> {
  const own = await ownPlanCapCents(userId);
  // An account's own limit is the last word: no seat raises it.
  if (own.capCents <= 0 || own.accountLimit || !teamsOpenTo(userId)) return own;
  let pool: number | null;
  let weekPool: number | null = null;
  try {
    pool = await teamPoolCapCents(userId);
    if (own.weekCents > 0) weekPool = await teamPoolCapCents(userId, new Date(), "week");
  } catch (err) {
    // Fall back to the own plan's cap (never to a larger one) and say so.
    logDbFailure("[cost-guard] team pool lookup failed, using the own plan's cap", err);
    captureDbFailure("[cost-guard] team pool lookup failed, using the own plan's cap", err, {
      tags: { scope: "cost-guard.team-pool" },
      extra: { userId },
    });
    return own;
  }
  if (pool === null) return own;
  // A seat holder is entitled: the upgrade nudge never applies to them.
  const capCents = Math.max(own.capCents, pool);
  return {
    capCents,
    weekCents: own.weekCents > 0 ? Math.max(own.weekCents, weekPool ?? 0) : 0,
    freeCapApplied: false,
    ownSharePercent: own.ownSharePercent,
    extraCents: own.extraCents,
    ...(own.trialCapApplied && capCents === own.capCents ? { trialCapApplied: true } : {}),
  };
}

/** The plan's figures; with the weekly limit on, a day may use the brake's share of them. */
function planCaps(free: boolean, weekly: boolean): ResolvedCap {
  const day = free ? FREE_DAILY_COST_CAP_CENTS : DAILY_COST_CAP_CENTS;
  if (!weekly) return { capCents: day, weekCents: 0, freeCapApplied: free };
  return {
    capCents: day * WEEKLY_LIMIT_DAY_FACTOR,
    weekCents: Math.max(0, free ? FREE_WEEKLY_COST_CAP_CENTS : WEEKLY_COST_CAP_CENTS),
    freeCapApplied: free,
  };
}

/** The trial of Pro before those plans: its own daily cap, and seven of them in a week. */
function trialCaps(weekly: boolean): ResolvedCap {
  const day = TRIAL_DAILY_COST_CAP_CENTS;
  return {
    capCents: weekly ? day * WEEKLY_LIMIT_DAY_FACTOR : day,
    weekCents: weekly ? day * DAYS_IN_WEEK : 0,
    freeCapApplied: false,
    trialCapApplied: true,
  };
}

/**
 * The figures of the plans of 31 Dec 2026 (PLANS_V2_ENABLED): a week's amount
 * per plan, and the share of it one day may use (planDayBrakeCents).
 */
function planCapsV2(plan: string, role: string | null | undefined): ResolvedCap {
  // The own plan on purpose, as in ownPlanCapCents. effective-tier: own plan
  const free = !isEntitled(plan, role ?? undefined);
  const amount =
    role === "ADMIN" || plan === "ENTERPRISE" || plan === "MAX"
      ? PLAN_WEEKLY_CENTS.MAX
      : plan === "TEAM"
        ? PLAN_WEEKLY_CENTS.TEAM_SEAT
        : PLAN_WEEKLY_CENTS[free ? "FREE" : "PRO"];
  const weekCents = Math.max(0, amount);
  return { capCents: planDayBrakeCents(weekCents), weekCents, freeCapApplied: free };
}

/**
 * The account's own weekly limit in place of the plan's. The daily brake stays
 * the plan's, or a seventh of the account's limit where that is more: a limit
 * raised above the plan's could not be reached otherwise.
 */
function withAccountLimit(plan: ResolvedCap, limitCents: number | null | undefined): ResolvedCap {
  if (limitCents == null) return plan;
  const day = Math.ceil(limitCents / DAYS_IN_WEEK) * WEEKLY_LIMIT_DAY_FACTOR;
  return {
    capCents: plan.capCents > 0 ? Math.max(plan.capCents, day) : limitCents,
    weekCents: limitCents,
    // A bigger plan would not raise it, so there is nothing to sell here.
    freeCapApplied: false,
    accountLimit: true,
  };
}

// The free tier's daily limit: when the paywall is on, a non-entitled (free)
// user gets FREE_DAILY_COST_CAP_CENTS instead of the full cap — this is what
// bounds free classification/AUTO volume. When the paywall is off, or the user
// is entitled (paid/trial/admin), the normal cap applies and no extra lookup
// happens. A Klorn Teams seat's share is added by resolveCapCents above.
async function ownPlanCapCents(userId: string): Promise<ResolvedCap> {
  const weekly = aiWeeklyLimitOpenTo(userId);
  if (!PAYWALL_ENABLED && !weekly) return planCaps(false, false);
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        plan: true,
        role: true,
        proTrialEndsAt: true,
        ...(weekly
          ? { aiWeeklyLimitCents: true, aiOwnSharePercent: true, extraUsageCents: true }
          : {}),
      },
    });
    // The own plan on purpose: resolveCapCents layers the seat's pool on top.
    // effective-tier: own plan
    const free = PAYWALL_ENABLED && !!user && !isEntitled(user.plan, user.role ?? undefined);
    const onTrial = free && runningTrialEnd({ ...user, id: userId }) !== null;
    let plan: ResolvedCap;
    if (user && plansV2OpenTo(userId)) plan = planCapsV2(onTrial ? "PRO" : user.plan, user.role);
    else plan = onTrial ? trialCaps(weekly) : planCaps(free, weekly);
    const caps = withAccountLimit(plan, user?.aiWeeklyLimitCents);
    if (!weekly) return caps;
    const extraCents = user ? usableExtraCents(user) : 0;
    return { ...caps, ownSharePercent: user?.aiOwnSharePercent, extraCents };
  } catch (err) {
    // Fail OPEN to the normal cap (not closed to the free cap) — a deliberate
    // tradeoff. resolveCapCents runs for EVERY user, so failing closed to the
    // free cap would throttle PAYING users to 10¢ during any DB blip (and
    // recordCostUsage's overCap would then wrongly block their calls). A full
    // outage already fails closed downstream: checkCostGate's ledger read
    // throws and blocks the call. The residual exposure — a narrow partial
    // failure letting a free user spend at the paid cap — is bounded by the
    // GLOBAL daily cap and surfaced via captureDbFailure so an operator can act on
    // a sustained fault. It no-ops when Sentry is off.
    logDbFailure("[cost-guard] plan lookup failed, using default cap", err);
    captureDbFailure("[cost-guard] plan lookup failed, using default cap", err, {
      tags: { scope: "cost-guard.resolve-cap" },
      extra: { userId },
    });
  }
  return plansV2OpenTo(userId) ? planCapsV2("PRO", null) : planCaps(false, weekly);
}

/**
 * How much of the daily cap only the judge may spend.
 *
 * On 2026-10-15 a credit top-up brought the LLM back at 22:07; by 22:28 the
 * account had spent 101¢ of a 100¢ cap, nearly all of it chat/agent traffic on
 * a model 6.7x the judge's price. Every paid call was then blocked until UTC
 * midnight and the judge fell back to keywords, which structurally cannot emit
 * PUSH. The product's one promise went dark because a side surface spent the
 * budget first.
 *
 * `priority: "background"` was already documented as stopping background work
 * from starving chat, but it only feeds the concurrency pacer — this file
 * never read it — so neither direction was actually protected.
 *
 * Sizing, from the ledger rather than from the prompt: every call pre-bills a
 * nominal 2000 prompt + 500 completion tokens (llm-usage.ts), and the true-up
 * only charges positive deltas, so that floor is never refunded. At
 * gemini-2.5-flash rates ($0.30/$2.50 per M) that is ~0.185¢ a call, so the recommended 25¢
 * buys roughly 135 classifications a day — not the ~1000 an earlier version of
 * this comment claimed from the raw ~700-token prompt size. A mailbox taking
 * more than ~135 new messages a day, or one whose low-confidence tail
 * escalates through the judge dial, needs more than 25¢.
 *
 * Two things the name does not say. The reserve is headroom above the ordinary
 * line, not a separate bucket: judge spend lands in the same daily total, so a
 * heavy classification day still shrinks what chat has left. And on the free
 * tier the clamp bites — a 25¢ reserve against a 10¢ cap leaves ordinary calls
 * 5¢, halving them.
 *
 * SORTING_SHARE_PERCENT says the same as a share of the account's limit and then
 * replaces the fixed cents (sorting-share.ts). Both at 0 disable the reserve and
 * restore the previous behaviour exactly.
 */
function effectiveCap(fullCap: number, reserved: boolean | undefined, days = 1): number {
  return reserved ? fullCap : fullCap - sortingShareCents(fullCap, days);
}

/** What the account has used: today, and this week (the same as today while the limit is daily). */
interface Spent {
  day: number;
  week: number;
}

async function readSpent(userId: string, weekly: boolean, now: Date): Promise<Spent> {
  const today = utcDayKey(now);
  if (!weekly) {
    const row = await prisma.llmCostLedger.findUnique({
      where: { userId_dayKey: { userId, dayKey: today } },
      select: { cents: true },
    });
    const day = row?.cents ?? 0;
    return { day, week: day };
  }
  const rows = await prisma.llmCostLedger.findMany({
    where: { userId, dayKey: { gte: utcDayKey(weekStart(now)) } },
    select: { dayKey: true, cents: true, extraCents: true },
  });
  // What bought extra usage paid for is no part of the week.
  const counted = (row: { cents: number; extraCents?: number }) =>
    row.cents - (row.extraCents ?? 0);
  const todays = rows.find((row) => row.dayKey === today);
  return {
    day: todays ? counted(todays) : 0,
    week: rows.reduce((sum, row) => sum + counted(row), 0),
  };
}

/** One limit a call has to stay under. `fullCents` is the limit before the sorting share. */
interface Line {
  period: LimitPeriod;
  usedCents: number;
  capCents: number;
  fullCents: number;
  /** The limit the user set for themselves. */
  own?: boolean;
}

/** The user's own limit in cents; 0 = none set. */
function ownLimitCents(caps: ResolvedCap): number {
  if (!caps.ownSharePercent || caps.weekCents <= 0) return 0;
  return Math.max(1, Math.floor((caps.weekCents * caps.ownSharePercent) / 100));
}

/**
 * The limits in force. Past several, the first is the one to name: the user's
 * own, which they can change at once, then the week's, then the day's. Sorting
 * is not held to the user's own limit: mail never stops being sorted for it.
 * Extra usage the account bought lengthens the week and lifts the daily brake;
 * the user's own limit it leaves alone.
 */
function linesFor(caps: ResolvedCap, spent: Spent, reserved: boolean | undefined): Line[] {
  const own = reserved ? 0 : ownLimitCents(caps);
  const extra = caps.weekCents > 0 ? (caps.extraCents ?? 0) : 0;
  const week = effectiveCap(caps.weekCents, reserved, DAYS_IN_WEEK);
  const lines: Line[] = [
    { period: "week", usedCents: spent.week, capCents: own, fullCents: own, own: true },
    {
      period: "week",
      usedCents: spent.week,
      capCents: week > 0 ? week + extra : week,
      fullCents: caps.weekCents,
    },
    {
      period: "day",
      usedCents: spent.day,
      capCents: extra > 0 ? 0 : effectiveCap(caps.capCents, reserved),
      fullCents: caps.capCents,
    },
  ];
  return lines.filter((line) => line.capCents > 0);
}

const roomIn = (line: Line) => line.capCents - line.usedCents;

/**
 * Tell the operator that an account ran into its limit: only for a plan's REAL
 * ceiling. With a reserve active, an ordinary call stopping at (cap - reserve)
 * is the feature working — the judge still has budget and nothing has degraded.
 * Alerting there would spend the once-per-day dedupe and then swallow the
 * full-cap alert, which is the one that means the judge has actually gone dark.
 * A limit somebody set for this account is reached on purpose.
 */
function reportTrip(userId: string, caps: ResolvedCap, line: Line): void {
  if (line.own || line.capCents !== line.fullCents || caps.accountLimit) return;
  // Fire-and-forget visibility: once per user per UTC day (deduped inside).
  void notifyCostCapTrip({
    scope: "user",
    userId,
    usedCents: line.usedCents,
    capCents: line.capCents,
    ...(line.period === "week" ? { period: "week" as const } : {}),
  });
}

/** What the gate says, without telling anyone. */
function assess(caps: ResolvedCap, spent: Spent, reserved: boolean | undefined) {
  const lines = linesFor(caps, spent, reserved);
  const { freeCapApplied, trialCapApplied } = caps;
  if (lines.length === 0) {
    const result: CostGateResult = {
      allowed: true,
      remainingCents: Number.POSITIVE_INFINITY,
      usedCents: 0,
      capCents: 0,
      freeCapApplied,
    };
    return { result, refusedBy: null };
  }
  const refusedBy = lines.find((line) => roomIn(line) <= 0) ?? null;
  const line = refusedBy ?? lines.reduce((a, b) => (roomIn(b) < roomIn(a) ? b : a));
  const { usedCents, capCents, period } = line;
  const own = ownLimitCents(caps);
  const result: CostGateResult = {
    allowed: !refusedBy,
    remainingCents: refusedBy ? 0 : roomIn(line),
    usedCents,
    capCents,
    freeCapApplied,
    ...(trialCapApplied ? { trialCapApplied } : {}),
    ...(caps.weekCents > 0 ? { period } : {}),
    ...(own > 0 && spent.week >= own ? { ownLimitReached: true } : {}),
    ...(reserved && caps.weekCents > 0 && linesFor(caps, spent, false).some((l) => roomIn(l) <= 0)
      ? { sortingShareOnly: true }
      : {}),
    ...(refusedBy
      ? {
          reason: `${period === "week" ? "Weekly" : "Daily"} cap reached (${usedCents}¢/${capCents}¢)`,
        }
      : {}),
  };
  return { result, refusedBy };
}

/**
 * Check whether `userId` is allowed to make another paid LLM call now.
 * Reads but does not mutate. Cap = 0 disables the gate entirely.
 *
 * `reserved` marks a call that may draw on the judge's reserved slice. Only
 * the firewall judge passes it: it is the one surface whose failure is
 * invisible to the user, because mail keeps being sorted — just without the
 * lane the product is sold on.
 */
export async function checkCostGate(
  userId: string,
  options: { reserved?: boolean } = {},
): Promise<CostGateResult> {
  const caps = await resolveCapCents(userId);
  if (linesFor(caps, { day: 0, week: 0 }, options.reserved).length === 0) {
    return assess(caps, { day: 0, week: 0 }, options.reserved).result;
  }
  const spent = await readSpent(userId, caps.weekCents > 0, new Date());
  const { result, refusedBy } = assess(caps, spent, options.reserved);
  if (refusedBy) reportTrip(userId, caps, refusedBy);
  return result;
}

/**
 * What this call used past the week's own amount, paid from the extra usage the
 * account bought. `caps` and `spent` are as they stand after the call; the
 * answer is both as they stand once it is paid.
 */
async function payFromExtraUsage(
  userId: string,
  dayKey: string,
  caps: ResolvedCap,
  spent: Spent,
  call: { cents: number; reserved: boolean | undefined },
): Promise<{ caps: ResolvedCap; spent: Spent }> {
  const extra = caps.extraCents ?? 0;
  if (extra <= 0 || caps.weekCents <= 0) return { caps, spent };
  const past = spent.week - effectiveCap(caps.weekCents, call.reserved, DAYS_IN_WEEK);
  const taken = await takeExtraUsage(userId, dayKey, Math.min(call.cents, past, extra));
  return {
    caps: { ...caps, extraCents: extra - taken },
    spent: { day: spent.day - taken, week: spent.week - taken },
  };
}

/** Where the account stands this week, for the bar in Settings (ai-share.ts). */
export interface WeekStanding {
  /** Used this week, with what is still too small for the ledger's whole cents. */
  usedCents: number;
  limitCents: number;
  /** The share of it the user allows themselves; null = no limit of their own. */
  ownSharePercent: number | null;
  /** Extra usage left (extra-usage.ts), in cents. */
  extraCents: number;
  /** What the gate would say to an ordinary call, and to mail sorting. */
  ordinary: CostGateResult;
  sorting: CostGateResult;
}

/** Null while the limit is not weekly for this account. Fires no alert. */
export async function readWeekStanding(
  userId: string,
  now: Date = new Date(),
): Promise<WeekStanding | null> {
  const caps = await resolveCapCents(userId);
  if (caps.weekCents <= 0) return null;
  const spent = await readSpent(userId, true, now);
  const carried = fractionalCarry.get(userId);
  return {
    usedCents: spent.week + (carried?.dayKey === utcDayKey(now) ? carried.frac : 0),
    limitCents: caps.weekCents,
    ownSharePercent: caps.ownSharePercent ?? null,
    extraCents: caps.extraCents ?? 0,
    ordinary: assess(caps, spent, false).result,
    sorting: assess(caps, spent, true).result,
  };
}

/**
 * A Free user's daily AI allowance as GET /api/billing/status reports it
 * (paid-launch plan B1). Amounts are USD cents, like the ledger.
 */
export interface FreeAllowance {
  /** Spent today (UTC) across every AI call this user made. */
  usedCents: number;
  /**
   * Where ordinary calls (assistant, summaries, briefings) stop: the free cap
   * minus the judge's reserve. That is the moment the user feels the limit.
   */
  limitCents: number;
  /** usedCents >= limitCents: the gate now refuses ordinary calls. */
  exhausted: boolean;
  /** When the allowance starts over: the next 00:00 UTC (the ledger's day). */
  resetsAt: string;
}

function nextUtcMidnight(now: Date): Date {
  const next = new Date(now.getTime());
  next.setUTCHours(24, 0, 0, 0);
  return next;
}

/**
 * Read, never spend: what checkCostGate would decide for an ordinary call,
 * for a user on the FREE cap. Null for anyone else — entitled users, a Klorn
 * Teams seat, the paywall off, or a disabled free cap — so those payloads stay
 * as they were. Fires no cost-cap alert (only a real call crossing the cap is
 * an incident). A ledger read failure propagates; the route turns it into
 * "no allowance shown" rather than failing the page.
 */
export async function readFreeAllowance(
  userId: string,
  now: Date = new Date(),
): Promise<FreeAllowance | null> {
  const { capCents: fullCap, weekCents, freeCapApplied } = await resolveCapCents(userId);
  // With the weekly limit the bar says it (ai-share.ts); a daily figure would contradict it.
  if (!freeCapApplied || weekCents > 0) return null;
  const limitCents = effectiveCap(fullCap, false);
  if (limitCents <= 0) return null;
  const row = await prisma.llmCostLedger.findUnique({
    where: { userId_dayKey: { userId, dayKey: utcDayKey(now) } },
    select: { cents: true },
  });
  const usedCents = row?.cents ?? 0;
  return {
    usedCents,
    limitCents,
    exhausted: usedCents >= limitCents,
    resetsAt: nextUtcMidnight(now).toISOString(),
  };
}

// Fractional-cent carry per user for today. The DB column stays integer
// cents (no schema change): sub-cent charges accumulate here and flush to
// the ledger as whole cents once they add up. In-memory and single-instance
// by the same argument as the global accumulator below; worst case on a
// restart is under 1¢ of forgiven carry per active user.
const fractionalCarry = new Map<string, { dayKey: string; frac: number }>();

/**
 * Record an LLM call against today's ledger. `cents` is the estimated cost
 * in USD cents and MAY be fractional (0.01¢ precision) — whole cents land in
 * the integer DB column, the sub-cent remainder carries in memory. Use 0 for
 * free models so the call still counts toward usage tracking.
 */
export async function recordCostUsage(
  userId: string,
  cents: number,
  model: string | null,
  options: { reserved?: boolean } = {},
): Promise<{
  totalCents: number;
  overCap: boolean;
  period?: LimitPeriod;
  ownLimitReached?: boolean;
} | null> {
  const safeCents = Number.isFinite(cents) ? Math.max(0, cents) : 0;
  const now = new Date();
  const dayKey = utcDayKey(now);
  const carried = fractionalCarry.get(userId);
  const priorFrac = carried && carried.dayKey === dayKey ? carried.frac : 0;
  const combined = priorFrac + safeCents;
  const wholeCents = Math.floor(combined + 1e-9);
  const nextFrac = Math.max(0, Math.round((combined - wholeCents) * 10_000) / 10_000);
  try {
    // The increment is atomic, and we read the post-increment total back so the
    // caller can close the check-then-act TOCTOU: two concurrent calls can both
    // pass the read-side checkCostGate, but only the increments that actually
    // cross the cap report overCap=true.
    const row = await prisma.llmCostLedger.upsert({
      where: { userId_dayKey: { userId, dayKey } },
      create: {
        userId,
        dayKey,
        cents: wholeCents,
        callCount: 1,
        lastModel: model,
      },
      update: {
        cents: { increment: wholeCents },
        callCount: { increment: 1 },
        lastModel: model ?? undefined,
      },
      select: { cents: true },
    });
    // Commit the carry only after the DB write landed: on failure the whole
    // charge is dropped (existing best-effort contract), not half-absorbed.
    fractionalCarry.set(userId, { dayKey, frac: nextFrac });
    const resolved = await resolveCapCents(userId);
    const weekly = resolved.weekCents > 0;
    const used = weekly ? await readSpent(userId, true, now) : { day: row.cents, week: row.cents };
    const { caps, spent } = await payFromExtraUsage(userId, dayKey, resolved, used, {
      cents: wholeCents,
      reserved: options.reserved,
    });
    const crossed = linesFor(caps, spent, options.reserved).find((line) => roomIn(line) < 0);
    // The increment that crossed the REAL ceiling — surface it (deduped per day).
    if (crossed) reportTrip(userId, caps, crossed);
    return {
      totalCents: row.cents,
      overCap: crossed !== undefined,
      ...(weekly && crossed ? { period: crossed.period } : {}),
      ...(crossed?.own ? { ownLimitReached: true } : {}),
    };
  } catch (err) {
    // The ledger is best-effort accounting; never fail the user-facing call
    // because of a write here. But a sustained failure means we're silently
    // dropping all cost accounting (and the cap can't bite) — surface it.
    logDbFailure("[cost-guard] failed to record usage", err);
    // `llmModel`, not `model`: the failure's own `model` fact (the Prisma model) would overwrite it.
    captureDbFailure("[cost-guard] failed to record usage", err, {
      tags: { scope: "cost-guard.record-usage" },
      extra: { userId, cents: safeCents, llmModel: model },
    });
    return null;
  }
}

// Moved to cents.ts (leaf module — llm-usage.ts needs it without dragging
// in this file's db.js/Prisma .env-autoload side effect). Re-exported so
// existing importers keep working.
export { usdToCents } from "./cents.js";

// ── Global daily ceiling ──────────────────────────────────────────────────
// Aggregate across every LLM call (per-user AND system-initiated) for one UTC
// day. This is the circuit breaker the per-user gate cannot be: it is the only
// gate that sees calls made without a userId — schedulers, reconcilers, the
// fallback-rejudge sweep.
//
// It lived in a module variable until 2026-08-04. On Render every deploy and
// every wake-from-idle restarts the container, and each restart forgot the
// day's spend and began again at zero, so the ceiling never actually bound.
// That is why the 2026-06-05 billing spike had no brake and
// BACKGROUND_AGENTS_DISABLED had to serve as one (index.ts) — which in turn
// disabled every scheduler, including outage repair and the key-headroom probe.
//
// The ledger is now a row per UTC day (GlobalCostLedger): the rollover is a new
// row rather than a timer, the increment is applied server-side so concurrent
// writers cannot lose spend, and the amount is stored as integer micro-cents so
// sub-cent classifications accumulate exactly — neither rounded up to 1¢ each
// (20x too fast) nor drifting the way accumulated floats do.

/** Storage precision: 1 cent = 10_000 micro-cents (matches the pre-bill). */
const MICRO_PER_CENT = 10_000;

/**
 * Check whether the global daily ceiling still allows another paid call. The
 * ceiling is GLOBAL_DAILY_COST_CAP_CENTS plus the paid Klorn Teams seat pools'
 * share (global-cost-ceiling.ts; exactly the base while TEAMS_ENABLED is off).
 */
export async function checkGlobalCostGate(): Promise<CostGateResult> {
  const cap = await globalDailyCapCents();
  if (cap <= 0) {
    return { allowed: true, remainingCents: Number.POSITIVE_INFINITY, usedCents: 0, capCents: 0 };
  }
  const row = await prisma.globalCostLedger.findUnique({
    where: { dayKey: utcDayKey(new Date()) },
    select: { microCents: true },
  });
  const used = (row?.microCents ?? 0) / MICRO_PER_CENT;
  if (used >= cap) {
    // Fire-and-forget visibility: once per UTC day (deduped inside).
    void notifyCostCapTrip({ scope: "global", usedCents: used, capCents: cap });
    return {
      allowed: false,
      remainingCents: 0,
      usedCents: used,
      capCents: cap,
      reason: `Global daily cap reached (${Math.round(used * 100) / 100}¢/${cap}¢)`,
    };
  }
  return { allowed: true, remainingCents: cap - used, usedCents: used, capCents: cap };
}

/**
 * Record cost against the global ceiling. Called for every LLM call that the
 * shared key pays for. Returns the post-increment total so the caller can
 * re-check it: two calls that both passed the read-side gate would otherwise
 * both slip through (the same check-then-act race the per-user path closes).
 *
 * Cap <= 0 disables the ceiling AND its ledger, symmetric with
 * checkGlobalCostGate: DB-less contexts (CI eval/canary jobs) rely on the
 * whole gate being inert, and a write here would throw before the judge call
 * ever ran. With a nonzero cap a failed write still throws — spend that
 * cannot be recorded must not happen (fail-closed, #1004).
 */
export async function recordGlobalCostUsage(
  cents: number,
): Promise<{ totalCents: number; overCap: boolean } | null> {
  if (GLOBAL_DAILY_COST_CAP_CENTS <= 0) return null;
  const amount = Number.isFinite(cents) ? Math.max(0, cents) : 0;
  if (amount <= 0) return null;
  const micro = Math.round(amount * MICRO_PER_CENT);
  if (micro <= 0) return null;
  const dayKey = utcDayKey(new Date());
  const row = await prisma.globalCostLedger.upsert({
    where: { dayKey },
    create: { dayKey, microCents: micro, callCount: 1 },
    update: { microCents: { increment: micro }, callCount: { increment: 1 } },
    select: { microCents: true },
  });
  const totalCents = row.microCents / MICRO_PER_CENT;
  const cap = await globalDailyCapCents();
  const overCap = cap > 0 && totalCents >= cap;
  if (overCap) {
    void notifyCostCapTrip({ scope: "global", usedCents: totalCents, capCents: cap });
  }
  return { totalCents, overCap };
}

/** Test seam: clear the per-user fractional carries. */
export function __resetGlobalSpendForTest(): void {
  fractionalCarry.clear();
}
