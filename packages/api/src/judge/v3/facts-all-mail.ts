/**
 * v3 facts on every new mail (V3_FACTS_ALL_MAIL, facts-all-mail-flag.ts).
 *
 * The sampled shadow (shadow.ts) skips a mail whenever anything is busy: one
 * extraction in flight per process, and no free background pacer slot at the
 * moment the judge finishes (the judge's own launch spacing usually still
 * holds it). That kept ~11% of new mail. Deadline chips need a due date on
 * every mail, so this path QUEUES instead of skipping, and still never gets in
 * the v2 judge's way:
 *  - lower priority: a call starts only when the background pacer has a free
 *    slot and nobody waiting (it never queues in the pacer: noWait), and at
 *    most pacer concurrency − 1 run at once, so the judge always has a slot.
 *    A busy pacer or a full RPM share defers the mail with backoff;
 *  - its own budget: never the judge reserve (background, not `reserved`);
 *    stops at V3_FACTS_CALL_SHARE_PCT of the user's background call count and
 *    RPM, keeps the user's ordinary-budget floor (as the shadow), and has its
 *    own caps: V3_FACTS_USER_DAILY_MAX mails and V3_FACTS_USER_DAILY_CENTS per
 *    user per UTC day, V3_FACTS_GLOBAL_DAILY_CENTS for everyone, and the last
 *    10% of the global ceiling stays free;
 *  - every skip is logged with its reason (no ids, no mail text) and counted
 *    (factsAllMailOutcomeCounts, plus a summary line every 100 outcomes);
 *  - a per-user sweep re-queues judged mail of the last V3_FACTS_MAX_AGE_HOURS
 *    with no facts row (a restart, a dropped or timed-out mail).
 *
 * Extraction only: it stores AttentionFacts and never changes a lane. Users on
 * their own provider key (BYOK) are extracted with that key, like their judge.
 * A user under JUDGE_V3_POLICY already gets live facts inside the judge.
 */

import { checkCostGate, checkGlobalCostGate } from "../../billing/cost-guard.js";
import { getUserUsage, type UserUsageSnapshot } from "../../billing/quota-limiter.js";
import {
  GLOBAL_DAILY_COST_CAP_CENTS,
  V3_FACTS_CALL_SHARE_PCT,
  V3_FACTS_GLOBAL_DAILY_CENTS,
  V3_FACTS_MAX_AGE_HOURS,
  V3_FACTS_MAX_IN_FLIGHT,
  V3_FACTS_MAX_WAIT_MS,
  V3_FACTS_QUEUE_MAX,
  V3_FACTS_SWEEP_INTERVAL_MS,
  V3_FACTS_USER_DAILY_CENTS,
  V3_FACTS_USER_DAILY_MAX,
} from "../../config.js";
import { db } from "../../db.js";
import { isBackgroundStopped } from "../../handover/stop-signal.js";
import { backgroundLlmPacer, type PacerLoad } from "../../llm/background-pacer.js";
import { getUserLlmCredentials } from "../../llm/llm-credentials.js";
import type { AutoResponseHeaders } from "../../mail/auto-response-headers.js";
import type { GmailRawEmail } from "../../mail/gmail-fetch.js";
import { isDataWipeFenceError } from "../../privacy/data-wipe-fence.js";
import type { ProviderCredentials } from "../../providers/index.js";
import { captureError } from "../../sentry.js";
import { withBesideMark } from "./beside.js";
import { besideOpenTo } from "./beside-flag.js";
import { isV3FactsAllMailEnabled } from "./facts-all-mail-flag.js";
import { extractFacts } from "./facts-extractor.js";
import { isJudgeV3PolicyEnabled } from "./flags.js";
import {
  buildFactsMailInput,
  prismaShadowDeps,
  type ShadowMail,
  senderVerdict,
  shadowMailFromRaw,
} from "./shadow.js";
import { type GateView, pacerHasRoom, shadowFloorCents } from "./shadow-budget.js";

/** A terminal result for one mail. "stored" and "exists" are not skips. */
export type FactsAllMailOutcome =
  | "stored"
  | "exists"
  | "disabled"
  | "policy_live"
  | "too_old"
  | "queue_full"
  | "gave_up"
  | "calls"
  | "user_daily_count"
  | "user_daily_budget"
  | "user_budget"
  | "global_budget"
  | "global_daily_budget"
  | "budget_unknown"
  | "cost_cap"
  | "wiped"
  | "failed";

const NOT_SKIPS: ReadonlySet<FactsAllMailOutcome> = new Set(["stored", "exists"]);

export type EnqueueResult = "queued" | "duplicate" | "disabled" | FactsAllMailOutcome;

type BudgetVerdict =
  | "ok"
  | "user_daily_count"
  | "user_daily_budget"
  | "user_budget"
  | "global_budget"
  | "global_daily_budget"
  | "budget_unknown";

export interface FactsAllMailSettings {
  maxInFlight: number;
  queueMax: number;
  userDailyMax: number;
  userDailyUsd: number;
  /** 0 = no extraction-only global cap. */
  globalDailyUsd: number;
  /** 0..1 share of the user's background call count and RPM. */
  callShare: number;
  maxAgeMs: number;
  maxWaitMs: number;
  sweepIntervalMs: number;
  /** Global ceiling (cents) that must stay free of extraction spend. */
  globalReserveCents: number;
  /** User's ordinary budget (cents) that must remain (capped at half the user's cap). */
  floorCents: number;
}

/** Share of the global daily ceiling kept free of extraction (as the shadow). */
const GLOBAL_RESERVE_SHARE = 0.1;

export function factsAllMailSettings(): FactsAllMailSettings {
  return {
    maxInFlight: Math.max(1, V3_FACTS_MAX_IN_FLIGHT),
    queueMax: Math.max(1, V3_FACTS_QUEUE_MAX),
    userDailyMax: Math.max(0, V3_FACTS_USER_DAILY_MAX),
    userDailyUsd: Math.max(0, V3_FACTS_USER_DAILY_CENTS) / 100,
    globalDailyUsd: Math.max(0, V3_FACTS_GLOBAL_DAILY_CENTS) / 100,
    callShare: Math.min(100, Math.max(0, V3_FACTS_CALL_SHARE_PCT)) / 100,
    maxAgeMs: Math.max(0, V3_FACTS_MAX_AGE_HOURS) * 60 * 60 * 1000,
    maxWaitMs: Math.max(0, V3_FACTS_MAX_WAIT_MS),
    sweepIntervalMs: Math.max(0, V3_FACTS_SWEEP_INTERVAL_MS),
    globalReserveCents:
      GLOBAL_DAILY_COST_CAP_CENTS > 0 ? GLOBAL_DAILY_COST_CAP_CENTS * GLOBAL_RESERVE_SHARE : 0,
    floorCents: shadowFloorCents(),
  };
}

export interface ExtractJob {
  userId: string;
  mail: ShadowMail;
  v2Tier: string | null;
  credentials: ProviderCredentials | undefined;
}

export interface FactsAllMailDeps {
  now(): Date;
  enabled(userId: string): boolean;
  policyLive(userId: string): boolean;
  hasFacts(userId: string, emailId: string): Promise<boolean>;
  /** This user's extracted mails and extraction spend since dayStart. */
  spentToday(userId: string, dayStart: Date): Promise<{ count: number; usd: number }>;
  /** Everyone's extraction spend since dayStart. */
  globalSpentTodayUsd(dayStart: Date): Promise<number>;
  costGates(userId: string): Promise<{
    user: GateView;
    global: { allowed: boolean; remainingCents: number };
  }>;
  usage(userId: string): UserUsageSnapshot;
  pacerLoad(): PacerLoad;
  /** The user's own provider key, if any (undefined = Klorn's providers). */
  credentials(userId: string): Promise<ProviderCredentials | undefined>;
  /** One extraction, stored. Throws PacerBusyError when no pacer slot is free now. */
  extractAndStore(job: ExtractJob): Promise<void>;
  /** Judged mail received since `since`, created before `createdBefore`, with no facts row; oldest first. */
  recentUnextracted(
    userId: string,
    since: Date,
    createdBefore: Date,
    limit: number,
  ): Promise<Array<{ mail: ShadowMail; v2Tier: string | null }>>;
  schedule(fn: () => void, ms: number): void;
  log(line: string): void;
  report(err: unknown, userId: string, emailId: string | null): void;
}

interface Job {
  userId: string;
  mail: ShadowMail;
  v2Tier: string | null;
  enqueuedAt: number;
  notBefore: number;
  attempts: number;
}

/** First deferral delay; doubles per attempt up to MAX_DEFER_MS. */
const BASE_DEFER_MS = 2_000;
const MAX_DEFER_MS = 60_000;
/** Shortest timer re-arm, so a burst of deferrals cannot spin. */
const MIN_TIMER_MS = 250;
/** Mails the sweep queues per user per pass, and how many recent rows it reads. */
export const SWEEP_BATCH = 50;
export const SWEEP_SCAN_LIMIT = 300;
/** The sweep leaves the live path this long to finish before it re-queues a mail. */
export const SWEEP_GRACE_MS = 5 * 60 * 1000;
const SUMMARY_EVERY = 100;

const PACER_BUSY_ERROR = "PacerBusyError";
const RPM_ERROR = "UserRateLimitedError";
const COST_CAP_ERROR = "DailyCostCapExceededError";

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Pure: does the user's ordinary budget keep its floor (at most half the cap)? */
export function headroomOk(gate: GateView, floorCents: number): boolean {
  if (!gate.allowed) return false;
  if (gate.capCents <= 0) return true;
  return gate.remainingCents >= Math.min(floorCents, gate.capCents / 2);
}

/** Pure: may extraction take another call from this user's background share now? */
export function callCountOk(u: UserUsageSnapshot, share: number): boolean {
  return u.backgroundDailyUsed < u.backgroundDailyCap * share;
}

/** Pure: is the user's RPM below the extraction's share (else wait, it frees within a minute)? */
export function rpmOk(u: UserUsageSnapshot, share: number): boolean {
  return u.rpmUsed < u.rpmCap * share;
}

/** Pure: extraction calls allowed at once — never the pacer's last slot. */
export function inFlightLimit(configured: number, load: PacerLoad): number {
  return Math.max(1, Math.min(configured, load.maxConcurrent - 1));
}

export function deferDelayMs(attempts: number): number {
  return Math.min(MAX_DEFER_MS, BASE_DEFER_MS * 2 ** Math.min(attempts, 10));
}

export interface FactsAllMailRunner {
  enqueue(userId: string, mail: ShadowMail, v2Tier: string | null): EnqueueResult;
  sweep(userId: string): Promise<number>;
  counts(): Record<string, number>;
  /** Resolves once nothing is in flight (does not wait for deferred mail's timers). */
  whenIdle(): Promise<void>;
  queueLength(): number;
}

export function createFactsAllMailRunner(
  deps: FactsAllMailDeps,
  settings: FactsAllMailSettings,
): FactsAllMailRunner {
  const queue: Job[] = [];
  const queuedKeys = new Set<string>();
  const lastServed = new Map<string, number>();
  const lastSweep = new Map<string, number>();
  const sweeping = new Set<string>();
  const running = new Set<Promise<void>>();
  const counts = new Map<string, number>();
  let sinceSummary = 0;
  let timerDue: number | null = null;

  const keyOf = (userId: string, emailId: string) => `${userId}\u0000${emailId}`;

  function bump(name: string): void {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }

  function record(outcome: FactsAllMailOutcome): FactsAllMailOutcome {
    bump(outcome);
    // Reason only: the ids are in Sentry for failures, never in the log line.
    if (!NOT_SKIPS.has(outcome)) deps.log(`[judge-v3] facts-all-mail skipped: ${outcome}`);
    if (++sinceSummary >= SUMMARY_EVERY) {
      sinceSummary = 0;
      deps.log(
        `[judge-v3] facts-all-mail outcomes since boot: ${JSON.stringify(Object.fromEntries(counts))}`,
      );
    }
    return outcome;
  }

  async function budgetVerdict(userId: string, now: Date): Promise<BudgetVerdict> {
    const day = utcDayStart(now);
    let spent: { count: number; usd: number };
    let spentAll: number;
    let gates: Awaited<ReturnType<FactsAllMailDeps["costGates"]>>;
    try {
      [spent, spentAll, gates] = await Promise.all([
        deps.spentToday(userId, day),
        deps.globalSpentTodayUsd(day),
        deps.costGates(userId),
      ]);
    } catch {
      return "budget_unknown";
    }
    if (spent.count >= settings.userDailyMax) return "user_daily_count";
    if (spent.usd >= settings.userDailyUsd) return "user_daily_budget";
    if (!headroomOk(gates.user, settings.floorCents)) return "user_budget";
    if (!gates.global.allowed || gates.global.remainingCents < settings.globalReserveCents) {
      return "global_budget";
    }
    if (settings.globalDailyUsd > 0 && spentAll >= settings.globalDailyUsd) {
      return "global_daily_budget";
    }
    return "ok";
  }

  async function attempt(job: Job): Promise<FactsAllMailOutcome | "deferred"> {
    const now = deps.now();
    if (now.getTime() - job.enqueuedAt > settings.maxWaitMs) return "gave_up";
    if (!deps.enabled(job.userId)) return "disabled";
    if (deps.policyLive(job.userId)) return "policy_live";
    const usage = deps.usage(job.userId);
    // The judge first: a busy pacer or RPM frees up within seconds, so wait.
    if (!pacerHasRoom(deps.pacerLoad()) || !rpmOk(usage, settings.callShare)) return "deferred";
    // The daily count does not free up until midnight: the rest is the judge's.
    if (!callCountOk(usage, settings.callShare)) return "calls";
    if (await deps.hasFacts(job.userId, job.mail.emailId)) return "exists";
    const verdict = await budgetVerdict(job.userId, now);
    if (verdict !== "ok") return verdict;
    const credentials = await deps.credentials(job.userId);
    await deps.extractAndStore({
      userId: job.userId,
      mail: job.mail,
      v2Tier: job.v2Tier,
      credentials,
    });
    return "stored";
  }

  function classify(err: unknown, job: Job): FactsAllMailOutcome | "deferred" {
    const name = err instanceof Error ? err.name : "unknown";
    // The pacer slot went to someone else between the check and the call, or
    // the RPM window filled: both free up, so wait like a busy pacer.
    if (name === PACER_BUSY_ERROR || name === RPM_ERROR) return "deferred";
    if (name === COST_CAP_ERROR) return "cost_cap";
    // A data wipe in progress rejected the write: expected, not an incident.
    if (isDataWipeFenceError(err)) return "wiped";
    deps.report(err, job.userId, job.mail.emailId);
    return "failed";
  }

  async function processJob(job: Job): Promise<void> {
    let outcome: FactsAllMailOutcome | "deferred";
    try {
      outcome = await attempt(job);
    } catch (err) {
      outcome = classify(err, job);
    }
    if (outcome === "deferred") {
      job.attempts++;
      job.notBefore = deps.now().getTime() + deferDelayMs(job.attempts);
      bump("deferred");
      queue.push(job);
      return;
    }
    queuedKeys.delete(keyOf(job.userId, job.mail.emailId));
    record(outcome);
  }

  /** The ready job whose user was served least recently (round-robin across users). */
  function pickReady(nowMs: number): number {
    let pick = -1;
    let pickServed = Number.POSITIVE_INFINITY;
    for (let i = 0; i < queue.length; i++) {
      const job = queue[i] as Job;
      if (job.notBefore > nowMs) continue;
      const served = lastServed.get(job.userId) ?? 0;
      if (served < pickServed) {
        pick = i;
        pickServed = served;
      }
    }
    return pick;
  }

  function armTimer(nowMs: number): void {
    if (queue.length === 0) return;
    let earliest = Number.POSITIVE_INFINITY;
    for (const job of queue) earliest = Math.min(earliest, job.notBefore);
    const due = Math.max(earliest, nowMs + MIN_TIMER_MS);
    if (timerDue !== null && timerDue <= due) return;
    timerDue = due;
    deps.schedule(() => {
      timerDue = null;
      pump();
    }, due - nowMs);
  }

  function pump(): void {
    const nowMs = deps.now().getTime();
    const limit = inFlightLimit(settings.maxInFlight, deps.pacerLoad());
    while (running.size < limit) {
      const i = pickReady(nowMs);
      if (i < 0) break;
      const [job] = queue.splice(i, 1) as [Job];
      lastServed.set(job.userId, nowMs);
      const p: Promise<void> = processJob(job).finally(() => {
        running.delete(p);
        pump();
      });
      running.add(p);
    }
    // Every slot busy: the running call's finally pumps again, so a timer
    // here would only spin while the call is in flight.
    if (running.size < limit) armTimer(nowMs);
  }

  function enqueue(userId: string, mail: ShadowMail, v2Tier: string | null): EnqueueResult {
    if (!deps.enabled(userId)) return "disabled";
    if (deps.policyLive(userId)) return record("policy_live");
    const nowMs = deps.now().getTime();
    if (nowMs - mail.receivedAt.getTime() > settings.maxAgeMs) return record("too_old");
    const key = keyOf(userId, mail.emailId);
    if (queuedKeys.has(key)) return "duplicate";
    if (queue.length >= settings.queueMax) return record("queue_full");
    queuedKeys.add(key);
    queue.push({ userId, mail, v2Tier, enqueuedAt: nowMs, notBefore: nowMs, attempts: 0 });
    pump();
    return "queued";
  }

  /** Claims this user's sweep slot: covered, not swept within the interval, not running. */
  function claimSweep(userId: string, nowMs: number): boolean {
    if (!deps.enabled(userId) || deps.policyLive(userId)) return false;
    const last = lastSweep.get(userId);
    if (last !== undefined && nowMs - last < settings.sweepIntervalMs) return false;
    if (sweeping.has(userId)) return false;
    lastSweep.set(userId, nowMs);
    sweeping.add(userId);
    return true;
  }

  /**
   * Mail this user's budget would refuse anyway is not re-queued (each refusal
   * was logged when the mail was skipped); the hold is counted.
   */
  async function sweepHeld(userId: string, now: Date): Promise<boolean> {
    const held =
      !callCountOk(deps.usage(userId), settings.callShare) ||
      (await budgetVerdict(userId, now)) !== "ok";
    if (held) bump("sweep_held");
    return held;
  }

  async function sweep(userId: string): Promise<number> {
    const now = deps.now();
    const nowMs = now.getTime();
    if (!claimSweep(userId, nowMs)) return 0;
    try {
      const room = settings.queueMax - queue.length;
      if (room <= 0 || (await sweepHeld(userId, now))) return 0;
      const rows = await deps.recentUnextracted(
        userId,
        new Date(nowMs - settings.maxAgeMs),
        new Date(nowMs - SWEEP_GRACE_MS),
        Math.min(room, SWEEP_BATCH),
      );
      let queued = 0;
      for (const row of rows) {
        if (enqueue(userId, row.mail, row.v2Tier) === "queued") queued++;
      }
      if (queued > 0) {
        bump("sweep_queued");
        deps.log(`[judge-v3] facts-all-mail sweep queued ${queued} mail(s)`);
      }
      return queued;
    } catch (err) {
      deps.report(err, userId, null);
      return 0;
    } finally {
      sweeping.delete(userId);
    }
  }

  return {
    enqueue,
    sweep,
    counts: () => Object.fromEntries(counts),
    async whenIdle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
    queueLength: () => queue.length,
  };
}

// ── Production wiring ──────────────────────────────────────────────────

/** The all-users spend sum is read at most once a minute per process: it scans the day. */
const GLOBAL_SPEND_CACHE_MS = 60_000;
let globalSpend: { at: number; day: number; usd: number } | null = null;

function hasOwnKey(c: ProviderCredentials): boolean {
  return Boolean(c.anthropicApiKey || c.geminiApiKey || c.openAiApiKey);
}

/** EmailMessage columns the sweep reads to rebuild the extractor's input. */
const SWEEP_EMAIL_SELECT = {
  id: true,
  threadId: true,
  from: true,
  to: true,
  cc: true,
  subject: true,
  snippet: true,
  body: true,
  labels: true,
  receivedAt: true,
  listUnsubscribeMailto: true,
  listUnsubscribeUrl: true,
  autoResponseHeaders: true,
  dmarcPass: true,
  authentication: true,
  attachments: { select: { mimeType: true, filename: true } },
} as const;

interface SweepEmailRow {
  id: string;
  threadId: string | null;
  from: string;
  to: string;
  cc: string | null;
  subject: string;
  snippet: string | null;
  body: string | null;
  labels: string[];
  receivedAt: Date;
  listUnsubscribeMailto: string | null;
  listUnsubscribeUrl: string | null;
  autoResponseHeaders: unknown;
  dmarcPass: boolean | null;
  authentication: unknown;
  attachments: Array<{ mimeType: string; filename: string }>;
}

function headerField(raw: unknown, field: keyof AutoResponseHeaders): string | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const value = (raw as Record<string, unknown>)[field];
  return typeof value === "string" ? value : null;
}

/**
 * The extractor's view of a stored mail (the sweep). Headers the row does not
 * keep (the Date header) are unknown (null), as for a producer that never
 * read them; the shadow and the live path read them from the raw message.
 */
export function shadowMailFromRow(row: SweepEmailRow): ShadowMail {
  const authenticated =
    row.dmarcPass ??
    (typeof row.authentication === "object" && row.authentication !== null
      ? senderVerdict(row.authentication as Parameters<typeof senderVerdict>[0])
      : null);
  return {
    emailId: row.id,
    threadId: row.threadId,
    from: row.from,
    to: row.to || null,
    cc: row.cc || null,
    subject: row.subject,
    snippet: row.snippet,
    body: row.body,
    labels: row.labels,
    receivedAt: row.receivedAt,
    hasListUnsubscribe: row.listUnsubscribeMailto != null || row.listUnsubscribeUrl != null,
    listId: headerField(row.autoResponseHeaders, "listId"),
    precedence: headerField(row.autoResponseHeaders, "precedence"),
    autoSubmitted: headerField(row.autoResponseHeaders, "autoSubmitted"),
    dateHeader: null,
    senderAuthenticated: authenticated,
    hasCalendarInvite: row.attachments.some(
      (a) => a.mimeType === "text/calendar" || a.filename.toLowerCase().endsWith(".ics"),
    )
      ? true
      : null,
  };
}

export const prismaFactsAllMailDeps: FactsAllMailDeps = {
  now: () => new Date(),
  enabled: isV3FactsAllMailEnabled,
  policyLive: isJudgeV3PolicyEnabled,
  async hasFacts(userId, emailId) {
    const row = await db.attentionFacts.findUnique({
      where: { userId_source_sourceId: { userId, source: "EMAIL", sourceId: emailId } },
      select: { id: true },
    });
    return row !== null;
  },
  async spentToday(userId, dayStart) {
    const agg = await db.attentionFacts.aggregate({
      where: { userId, extractedAt: { gte: dayStart } },
      _sum: { costUsd: true },
      _count: { _all: true },
    });
    return { count: agg._count._all, usd: agg._sum.costUsd ?? 0 };
  },
  async globalSpentTodayUsd(dayStart) {
    const day = dayStart.getTime();
    const at = Date.now();
    if (globalSpend && globalSpend.day === day && at - globalSpend.at < GLOBAL_SPEND_CACHE_MS) {
      return globalSpend.usd;
    }
    const agg = await db.attentionFacts.aggregate({
      where: { extractedAt: { gte: dayStart } },
      _sum: { costUsd: true },
    });
    const usd = agg._sum.costUsd ?? 0;
    globalSpend = { at, day, usd };
    return usd;
  },
  async costGates(userId) {
    const [user, global] = await Promise.all([checkCostGate(userId), checkGlobalCostGate()]);
    return { user, global };
  },
  usage: getUserUsage,
  pacerLoad: () => backgroundLlmPacer.load(),
  async credentials(userId) {
    const c = await getUserLlmCredentials(userId);
    return hasOwnKey(c) ? c : undefined;
  },
  async extractAndStore({ userId, mail, v2Tier, credentials }) {
    const { input, userAddresses } = await buildFactsMailInput(userId, mail, prismaShadowDeps);
    // noWait: claim a free background pacer slot now or throw PacerBusyError;
    // never queue behind (or in front of) the judge. Never `reserved`.
    const startedAt = performance.now();
    const extraction = await extractFacts(input, {
      userId,
      noWait: true,
      ...(credentials ? { credentials } : {}),
    });
    const ms = performance.now() - startedAt;
    const relationship = await prismaShadowDeps.relationship(
      userId,
      mail.from,
      userAddresses,
      mail.senderAuthenticated,
      mail.emailId,
    );
    const now = new Date();
    await prismaShadowDeps.save({
      userId,
      source: "EMAIL",
      sourceId: mail.emailId,
      extraction: besideOpenTo(userId)
        ? await withBesideMark({ userId, mail, v2Tier, extraction, relationship, ms, now })
        : extraction,
      relationship,
      v2Tier,
      extractedAt: now,
    });
  },
  async recentUnextracted(userId, since, createdBefore, limit) {
    const emails = (await db.emailMessage.findMany({
      where: { userId, receivedAt: { gte: since }, createdAt: { lte: createdBefore } },
      select: SWEEP_EMAIL_SELECT,
      orderBy: { receivedAt: "desc" },
      take: SWEEP_SCAN_LIMIT,
    })) as SweepEmailRow[];
    if (emails.length === 0) return [];
    const ids = emails.map((e) => e.id);
    const [items, facts] = await Promise.all([
      db.attentionItem.findMany({
        where: { userId, source: "EMAIL", sourceId: { in: ids } },
        select: { sourceId: true, tier: true },
      }),
      db.attentionFacts.findMany({
        where: { userId, source: "EMAIL", sourceId: { in: ids } },
        select: { sourceId: true },
      }),
    ]);
    // Only judged mail (the live path runs after the judge); the backfill
    // judges the rest first.
    const tierOf = new Map(items.map((i) => [i.sourceId, i.tier ?? null]));
    const extracted = new Set(facts.map((f) => f.sourceId));
    return emails
      .filter((e) => tierOf.has(e.id) && !extracted.has(e.id))
      .reverse()
      .slice(0, limit)
      .map((e) => ({ mail: shadowMailFromRow(e), v2Tier: tierOf.get(e.id) ?? null }));
  },
  schedule(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref?.();
  },
  log: (line) => console.log(line),
  report(err, userId, emailId) {
    // Broken off by a stop: no fault. The sweep takes the mail again.
    if (isBackgroundStopped(err)) return;
    // Name and ids only: a DB or provider message can echo values.
    const name = err instanceof Error ? err.name : "unknown";
    console.warn("[judge-v3] facts-all-mail failed:", name);
    captureError(new Error(`judge-v3 facts-all-mail failed: ${name}`), {
      tags: { scope: "judge-v3-facts-all-mail" },
      extra: { userId, emailId },
    });
  },
};

let runner: FactsAllMailRunner | null = null;

function defaultRunner(): FactsAllMailRunner {
  runner ??= createFactsAllMailRunner(prismaFactsAllMailDeps, factsAllMailSettings());
  return runner;
}

/** Queue a freshly ingested mail (after its v2 lane is decided). Never throws. */
export function enqueueFactsForNewMail(
  userId: string,
  emailId: string,
  email: GmailRawEmail,
  v2Tier: string | null,
): EnqueueResult {
  return defaultRunner().enqueue(userId, shadowMailFromRaw(emailId, email), v2Tier);
}

/** Re-queue this user's judged recent mail that has no facts row. Never throws. */
export function sweepFactsAllMail(userId: string): Promise<number> {
  return defaultRunner().sweep(userId);
}

/** Outcomes since boot (skips by reason, deferrals, sweep passes). */
export function factsAllMailOutcomeCounts(): Record<string, number> {
  return runner ? runner.counts() : {};
}
