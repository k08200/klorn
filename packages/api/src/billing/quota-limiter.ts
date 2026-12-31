/**
 * Per-user LLM call limiter — protects upstream providers from runaway loops
 * AND protects the user's foreground chat from being starved by their own
 * background workers.
 *
 * Two windows are enforced per user:
 *   1. RPM   — sliding 60 s window, capped at LLM_USER_RPM. Shared between
 *              foreground and background calls — it's an upstream protection,
 *              not a budget allocation.
 *   2. Daily — calendar day (UTC). Split into two independent buckets so
 *              background work can never consume the entire daily cap:
 *                - "foreground" (user-initiated chat): LLM_USER_FOREGROUND_DAILY_CAP
 *                - "background" (autonomous-agent, classify, briefing, ...):
 *                  LLM_USER_BACKGROUND_DAILY_CAP
 *              Each bucket has its own counter; foreground keeps working even
 *              after background hits its cap, which is the entire point.
 *
 * A call that the user's OWN provider key (BYOK) serves costs Klorn nothing, so
 * it takes nothing from those two buckets (pricing-tiers.md). It is counted
 * apart, only against LLM_OWN_KEY_DAILY_BRAKE: a high stop for a runaway loop,
 * never a plan limit. When such a call ends up on Klorn's key after all,
 * openai.ts takes the ordinary count then (recordKlornKeyCall).
 *
 * The limiter is intentionally in-process: it is a safety net against bursts
 * and a fairness guarantee, not a billing source of truth. The real budget
 * ledger lives in TokenUsage (DB) and cost-guard.ts.
 */

import {
  LLM_BACKGROUND_RPM_MAX_WAIT_MS,
  LLM_OWN_KEY_DAILY_BRAKE,
  LLM_RPM_FOREGROUND_RESERVE,
  LLM_USER_BACKGROUND_DAILY_CAP,
  LLM_USER_FOREGROUND_DAILY_CAP,
  LLM_USER_RPM,
} from "../config.js";
import { nextDailyResetMs } from "../llm/model-fallback.js";
import { captureError } from "../sentry.js";
import { sortingShareOn } from "./sorting-share.js";

export type CallPriority = "foreground" | "background";

interface UserWindow {
  /** Timestamps of recent calls (any priority) for the RPM window */
  recent: number[];
  /** Calls within the current UTC day, per bucket */
  daily: { foreground: number; background: number };
  /** Calls the user's own key was to serve today: only the brake reads them. */
  ownKeyDaily: { foreground: number; background: number };
  /** The brake's trip was reported today. */
  ownKeyBrakeReported: boolean;
  /** Epoch ms at which the daily counters reset to 0 */
  dailyResetAt: number;
}

const windows = new Map<string, UserWindow>();

const RPM_WINDOW_MS = 60_000;
/** How far past the background count a reserved (lane judge) call may go. */
const JUDGE_COUNT_HEADROOM = 2;

function dailyCap(priority: CallPriority): number {
  return priority === "foreground" ? LLM_USER_FOREGROUND_DAILY_CAP : LLM_USER_BACKGROUND_DAILY_CAP;
}

/**
 * How many more calls the lane judge can make today: what is left of the
 * user's background count, with the judge's headroom while its reserve is on.
 */
export function judgeCallsLeft(userId: string): number {
  const used = getWindow(userId, Date.now()).daily.background;
  return Math.max(0, dailyCapFor("background", true) - used);
}

/** The daily count a call may reach, including the lane judge's headroom. */
function dailyCapFor(priority: CallPriority, reserved: boolean | undefined): number {
  const judgeHeadroom = reserved === true && sortingShareOn();
  return dailyCap(priority) * (judgeHeadroom ? JUDGE_COUNT_HEADROOM : 1);
}

/**
 * RPM admission limit per priority. The window itself is shared (upstream
 * protection), but background may never consume the last
 * LLM_RPM_FOREGROUND_RESERVE slots — so a mail-sync burst queueing through
 * awaitUserCallSlot leaves chat headroom instead of starving it.
 */
export function rpmCeilingFor(priority: CallPriority): number {
  if (priority === "foreground") return LLM_USER_RPM;
  return Math.max(1, LLM_USER_RPM - LLM_RPM_FOREGROUND_RESERVE);
}

function getWindow(userId: string, now: number): UserWindow {
  let w = windows.get(userId);
  if (!w) {
    w = {
      recent: [],
      daily: { foreground: 0, background: 0 },
      ownKeyDaily: { foreground: 0, background: 0 },
      ownKeyBrakeReported: false,
      dailyResetAt: nextDailyResetMs(new Date(now)),
    };
    windows.set(userId, w);
  }
  if (now >= w.dailyResetAt) {
    w.daily.foreground = 0;
    w.daily.background = 0;
    w.ownKeyDaily = { foreground: 0, background: 0 };
    w.ownKeyBrakeReported = false;
    w.dailyResetAt = nextDailyResetMs(new Date(now));
  }
  const cutoff = now - RPM_WINDOW_MS;
  while (w.recent.length > 0 && w.recent[0] < cutoff) {
    w.recent.shift();
  }
  return w;
}

interface CountOptions {
  cost?: number;
  priority?: CallPriority;
  /** A new-mail judge call: see checkAndRecordUserCall. */
  reserved?: boolean;
  /**
   * The caller holds a daily limit of its own, so the call is neither checked
   * against nor counted in the shared daily count: it can never take a call from
   * mail sorting. The per-minute window still applies. Never waits.
   */
  ownDailyLimit?: boolean;
  /**
   * The user's own key is to serve the call: counted against
   * LLM_OWN_KEY_DAILY_BRAKE alone. The per-minute window still applies.
   */
  ownKey?: boolean;
}

/** The counter a call belongs to, and how far that counter may go today. */
function dailyCount(
  w: UserWindow,
  priority: CallPriority,
  options: CountOptions,
): { counter: UserWindow["daily"]; cap: number } {
  return options.ownKey
    ? { counter: w.ownKeyDaily, cap: LLM_OWN_KEY_DAILY_BRAKE }
    : { counter: w.daily, cap: dailyCapFor(priority, options.reserved) };
}

/** The refusal for a full daily count. A tripped brake is a bug, so it is reported once a day. */
function dailyRefusal(
  userId: string,
  w: UserWindow,
  priority: CallPriority,
  options: CountOptions,
): UserRateLimitedError {
  if (options.ownKey && !w.ownKeyBrakeReported) {
    w.ownKeyBrakeReported = true;
    console.warn(
      `[quota] own-key brake: ${LLM_OWN_KEY_DAILY_BRAKE} ${priority} calls today (user ${userId})`,
    );
    captureError(new Error("Own-key daily call brake tripped"), {
      tags: { scope: "quota.own_key_brake" },
      extra: { userId, priority, brake: LLM_OWN_KEY_DAILY_BRAKE },
    });
  }
  return new UserRateLimitedError("daily", Math.max(0, w.dailyResetAt - Date.now()), priority);
}

export class UserRateLimitedError extends Error {
  retryAfterMs: number;
  reason: "rpm" | "daily";
  priority: CallPriority;
  constructor(reason: "rpm" | "daily", retryAfterMs: number, priority: CallPriority) {
    const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    const bucket = priority === "foreground" ? "chat" : "background";
    super(
      reason === "rpm"
        ? `You're sending requests too fast. Try again in ${seconds}s.`
        : `You've hit today's AI ${bucket} limit. Resets at UTC midnight (${seconds}s).`,
    );
    this.name = "UserRateLimitedError";
    this.retryAfterMs = retryAfterMs;
    this.reason = reason;
    this.priority = priority;
  }
}

/**
 * Throws if the user is over either window for this priority. Otherwise
 * records this call and returns silently. Default priority is "foreground"
 * — callers that come from background workers (autonomous-agent, briefing,
 * email classifier, etc.) MUST pass "background" so they can't starve chat.
 */
export function checkAndRecordUserCall(userId: string, options: CountOptions = {}): void {
  const cost = options.cost ?? 1;
  const priority = options.priority ?? "foreground";
  const now = Date.now();
  const w = getWindow(userId, now);

  const rpmLimit = rpmCeilingFor(priority);
  if (w.recent.length + cost > rpmLimit) {
    const oldestRelevant = w.recent[Math.max(0, w.recent.length - rpmLimit)];
    const retryAfter = Math.max(0, oldestRelevant + RPM_WINDOW_MS - now);
    throw new UserRateLimitedError("rpm", retryAfter, priority);
  }
  // With the judge reserve on (billing/sorting-share.ts), a reserved
  // (lane judge) call may go past this count, up to JUDGE_COUNT_HEADROOM times
  // it: classification runs up to ~4 calls a message, so 200 background calls
  // are gone by mid-morning on a busy mailbox and the cost reserve would never
  // be reached. It is still counted, so everything else stops sooner, and it
  // stays bounded — a mail flood, or a free/local model the cost cap cannot
  // see, cannot make it unlimited. Reserve off leaves the count exactly as it
  // was.
  const { counter, cap } = dailyCount(w, priority, options);
  if (!options.ownDailyLimit && counter[priority] + cost > cap) {
    throw dailyRefusal(userId, w, priority, options);
  }

  for (let i = 0; i < cost; i++) w.recent.push(now);
  if (!options.ownDailyLimit) counter[priority] += cost;
}

/**
 * A call admitted for the user's own key ends up on Klorn's key: take it from
 * the ordinary daily count now, or refuse it when that is used up. The
 * per-minute window already holds the call, so it is not read again.
 */
export function recordKlornKeyCall(
  userId: string,
  options: Pick<CountOptions, "priority" | "reserved"> = {},
): void {
  const priority = options.priority ?? "foreground";
  const w = getWindow(userId, Date.now());
  if (w.daily[priority] + 1 > dailyCapFor(priority, options.reserved)) {
    throw dailyRefusal(userId, w, priority, options);
  }
  w.daily[priority] += 1;
}

// Small random delay added to each re-check so a burst of parked waiters
// doesn't wake and re-contend on the exact same tick.
const SLOT_RETRY_JITTER_MAX_MS = 250;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface AwaitSlotOptions extends CountOptions {
  /**
   * Max time a background call may park for an RPM slot, counted from its turn
   * (a user's earlier background calls go first, see awaitUserCallSlot).
   * Defaults to LLM_BACKGROUND_RPM_MAX_WAIT_MS; 0 means fail fast.
   */
  maxWaitMs?: number;
}

/**
 * Like checkAndRecordUserCall, but a BACKGROUND call over the RPM window
 * parks until a slot frees (bounded by maxWaitMs) instead of failing.
 *
 * Why: the classify/summarize burst after a mail sync is legitimate work with
 * no user staring at a spinner — failing it instantly demoted every email past
 * slot LLM_USER_RPM to the keyword fallback, which is PERMANENT (a
 * fallback-judged email gets an AttentionItem, so the backfill sweep never
 * re-judges it). Measured on prod 2026-07-15: 34 of 58 emails in one sync
 * burst fell back, PUSH count 0. Waiting turns the burst into an ordered
 * drain at the background ceiling (see rpmCeilingFor).
 *
 * Foreground calls never wait — chat must fail fast with a clear retry-after.
 * Daily-cap exhaustion also fails fast at any priority: no wait shorter than
 * "until UTC midnight" can help, and parking promises for hours would leak.
 */
export async function awaitUserCallSlot(
  userId: string,
  options: AwaitSlotOptions = {},
): Promise<void> {
  const priority = options.priority ?? "foreground";
  const maxWaitMs = options.maxWaitMs ?? LLM_BACKGROUND_RPM_MAX_WAIT_MS;
  if (priority === "foreground" || maxWaitMs <= 0 || options.ownDailyLimit) {
    checkAndRecordUserCall(userId, options);
    return;
  }
  // A user's parking background calls take turns, oldest first, and each
  // call's wait deadline starts at its turn. Without the turn order a burst
  // (one judge call per new email, all arriving at once) parked together, every
  // call on its own clock from the same instant, and everything past what the
  // per-minute window admits within one deadline was refused into the
  // permanent keyword fallback. Turns are per user, so one user's burst never
  // delays another user's slot. A turn that throws still hands over.
  // A call that the daily count could never admit behind the turns already
  // waiting is refused now, instead of holding its work in memory until its
  // turn comes round only to be refused then.
  const cost = options.cost ?? 1;
  const ahead = pendingTurns.get(userId) ?? 0;
  const w = getWindow(userId, Date.now());
  const { counter, cap } = dailyCount(w, "background", options);
  if (counter.background + ahead + cost > cap) throw dailyRefusal(userId, w, priority, options);
  pendingTurns.set(userId, ahead + cost);
  const previous = backgroundTurns.get(userId) ?? Promise.resolve();
  let finishTurn: () => void = () => {};
  const turn = new Promise<void>((resolve) => {
    finishTurn = resolve;
  });
  const tail = previous.then(() => turn);
  backgroundTurns.set(userId, tail);
  try {
    await previous;
    await parkForSlot(userId, options, maxWaitMs);
  } finally {
    finishTurn();
    if (backgroundTurns.get(userId) === tail) backgroundTurns.delete(userId);
    const left = (pendingTurns.get(userId) ?? cost) - cost;
    if (left > 0) pendingTurns.set(userId, left);
    else pendingTurns.delete(userId);
  }
}

/** Per user: settles when the last queued background turn has finished. */
const backgroundTurns = new Map<string, Promise<void>>();
/** Per user: call cost of background turns queued or in progress. */
const pendingTurns = new Map<string, number>();

async function parkForSlot(
  userId: string,
  options: AwaitSlotOptions,
  maxWaitMs: number,
): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    try {
      checkAndRecordUserCall(userId, options);
      return;
    } catch (err) {
      if (!(err instanceof UserRateLimitedError) || err.reason !== "rpm") throw err;
      const now = Date.now();
      // If even the next free slot lands past the deadline, give up now —
      // the caller's fallback path is better than a wait that can't succeed.
      if (now + err.retryAfterMs > deadline) throw err;
      await sleep(err.retryAfterMs + Math.random() * SLOT_RETRY_JITTER_MAX_MS);
    }
  }
}

export interface UserUsageSnapshot {
  rpmUsed: number;
  rpmCap: number;
  /** Sum of both buckets — kept for clients still reading the unified total. */
  dailyUsed: number;
  /** Sum of both buckets — kept for clients still reading the unified total. */
  dailyCap: number;
  foregroundDailyUsed: number;
  foregroundDailyCap: number;
  backgroundDailyUsed: number;
  backgroundDailyCap: number;
  dailyResetAt: Date;
}

export function getUserUsage(userId: string): UserUsageSnapshot {
  const w = getWindow(userId, Date.now());
  const foregroundCap = LLM_USER_FOREGROUND_DAILY_CAP;
  const backgroundCap = LLM_USER_BACKGROUND_DAILY_CAP;
  return {
    rpmUsed: w.recent.length,
    rpmCap: LLM_USER_RPM,
    dailyUsed: w.daily.foreground + w.daily.background,
    dailyCap: foregroundCap + backgroundCap,
    foregroundDailyUsed: w.daily.foreground,
    foregroundDailyCap: foregroundCap,
    backgroundDailyUsed: w.daily.background,
    backgroundDailyCap: backgroundCap,
    dailyResetAt: new Date(w.dailyResetAt),
  };
}

/** Test/admin helper: drop all in-memory windows */
export function _resetAllUserWindowsForTests(): void {
  windows.clear();
  backgroundTurns.clear();
  pendingTurns.clear();
}
