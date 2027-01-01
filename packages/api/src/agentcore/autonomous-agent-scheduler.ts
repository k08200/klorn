/**
 * Autonomous agent scheduler — wraps the per-user agent (`runAgentForUser`)
 * in the global loop machinery: tick interval, per-user throttling, stale
 * pending-action expiry, idle-user gating, and lifecycle (start/stop).
 *
 * Split out of autonomous-agent.ts so the per-user reasoning brain
 * (~1300 lines) stays separate from the cron-style loop that drives it.
 * Public callers (index.ts) import startAutonomousAgent from this file.
 */

import { AGENT_CHECK_INTERVAL_MS, AGENT_IDLE_THRESHOLD_MS } from "../config.js";
import { db, prisma } from "../db.js";
import { mayStartBackgroundWork } from "../handover/role.js";
import { track } from "../handover/running-work.js";
import { bulkResolveAttentionForPendingActions } from "../judge/attention-mirror.js";
import { keptSettings } from "../kept-settings.js";
import { recipientFromToolArgs, recordFeedback } from "../learning/feedback.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import { effectivePlansOrOwn } from "../org/effective-tier.js";
import { hasLlmProvider } from "../providers/index.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import {
  markSchedulerDisabled,
  recordSchedulerTick,
  registerScheduler,
} from "../scheduler-heartbeat.js";
import { createSchedulerLease } from "../scheduler-lease.js";
import { newWork } from "../work-context.js";
import { resolveAgentEligibility } from "./agent-eligibility.js";
import { isUserIdleForAgent } from "./agent-idle.js";
import type { AgentMode } from "./agent-mode.js";
import { expiredResult } from "./approval-outcome.js";
import { runAgentForUser } from "./autonomous-agent.js";

const CHECK_INTERVAL_MS = AGENT_CHECK_INTERVAL_MS;
const CONCURRENCY_LIMIT = 5; // Max users to run concurrently
const PENDING_ACTION_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours — expire faster to prevent blocking

let intervalId: ReturnType<typeof setInterval> | null = null;
let firstRunTimer: ReturnType<typeof setTimeout> | null = null;

// In-process re-entrancy guard: a tick that outruns AGENT_CHECK_INTERVAL_MS must
// not overlap the next tick (duplicate concurrent LLM runs for the same users).
let agentTickInFlight = false;

// Cross-instance mutual exclusion (scheduler-lease.ts): its own lease row, so
// this loop and the automation scheduler never block each other, while only one
// instance runs the agent loop per tick when two overlap (a zero-downtime
// deploy). A row lease, not a session advisory lock: that one leaked behind
// Supavisor (lock and unlock on different pooled backends) on 2026-11-11.
const agentLease = createSchedulerLease({ name: "autonomous-agent", logPrefix: "[AGENT]" });

// Track last run per user to respect per-user interval. Module-local so the
// schedule survives across ticks but resets on process restart, which is
// fine because the per-user agentIntervalMin is the actual policy.
const lastRunTime = new Map<string, number>();

/** Expire stale pending actions — prevents deadlock when user ignores proposals */
async function expireStalePendingActions() {
  try {
    const cutoff = new Date(Date.now() - PENDING_ACTION_TTL_MS);
    type ExpiringRow = {
      id: string;
      userId: string;
      toolName: string;
      toolArgs: string;
      conversationId: string;
    };
    const expiringRows = (await db.pendingAction.findMany({
      where: { status: "PENDING", createdAt: { lt: cutoff } },
      select: { id: true, userId: true, toolName: true, toolArgs: true, conversationId: true },
    })) as ExpiringRow[];
    const expired = await db.pendingAction.updateMany({
      where: { status: "PENDING", createdAt: { lt: cutoff } },
      data: {
        status: "REJECTED",
        result: expiredResult(PENDING_ACTION_TTL_MS / (60 * 60 * 1000)),
      },
    });
    if (expired.count > 0) {
      console.log(`[AGENT] Expired ${expired.count} stale pending action(s)`);
      await bulkResolveAttentionForPendingActions(
        expiringRows.map((r: ExpiringRow) => r.id),
        "REJECTED",
      );
      // IGNORED is a distinct policy signal from REJECTED — the user didn't
      // say no, they just never showed up. Step 8.2 will weight these
      // differently when extracting "this user ignores X" rules.
      await Promise.all(
        expiringRows.map((row: ExpiringRow) =>
          recordFeedback({
            userId: row.userId,
            source: "PENDING_ACTION",
            sourceId: row.id,
            signal: "IGNORED",
            toolName: row.toolName,
            recipient: recipientFromToolArgs(row.toolArgs),
            threadId: row.conversationId,
          }),
        ),
      );
    }
  } catch (err) {
    // Best-effort cleanup that never blocks the agent loop — but a swallowed
    // failure here strands stale PENDING actions (deadlocking the loop) and
    // loses the IGNORED feedback signal, so leave a trace. console is the
    // signal when Sentry is off (captureError is then a no-op).
    logDbFailure("[AGENT] expireStalePendingActions failed", err, { level: "error" });
    captureDbFailure("[AGENT] expireStalePendingActions failed", err, {
      tags: { scope: "agent.expire-pending" },
    });
  }
}

/**
 * Tick entry point. Wraps the actual work in two guards: an in-process latch so
 * a tick that outruns the interval never overlaps the next one, and the
 * scheduler lease so only one instance runs the loop per tick. The lease logs a
 * skipped tick itself (rate-limited).
 */
async function runAutonomousAgent() {
  recordSchedulerTick("autonomous-agent");
  if (agentTickInFlight) {
    console.log("[AGENT] Previous tick still in flight — skipping this tick");
    return;
  }
  agentTickInFlight = true;
  try {
    await agentLease.runExclusive(runAgentTick);
  } catch (err) {
    // runAgentTick catches its own errors; this keeps anything that escapes
    // from becoming an unhandled rejection of the interval callback.
    logDbFailure("[AGENT] Scheduler tick failed", err, { level: "error" });
    captureDbFailure("[AGENT] Scheduler tick failed", err, { tags: { scope: "agent.scheduler" } });
  } finally {
    agentTickInFlight = false;
  }
}

/** Main scheduler loop — checks all users, respects per-user interval */
async function runAgentTick() {
  // Expire stale pending actions before running new cycles
  await expireStalePendingActions();

  // DB-based dedup — no in-memory pruning needed

  try {
    const configs = await keptSettings("agent", () => prisma.automationConfig.findMany());

    // Prune lastRunTime for users no longer in configs (prevents unbounded growth)
    const activeUserIds = new Set(configs.map((c) => c.userId));
    for (const userId of lastRunTime.keys()) {
      if (!activeUserIds.has(userId)) lastRunTime.delete(userId);
    }
    if (configs.length === 0) return;

    const now = Date.now();

    // Fetch user plans for feature gating, plus the latest device.lastActiveAt
    // per user so we can skip background cycles for abandoned/idle accounts.
    const userIds = configs.map((c) => c.userId);
    const [users, latestDevices] = await Promise.all([
      prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, plan: true, role: true },
      }),
      prisma.device.groupBy({
        by: ["userId"],
        where: { userId: { in: userIds } },
        _max: { lastActiveAt: true },
      }),
    ]);
    // Keep role so planHasFeature's ADMIN bypass applies here too (an ADMIN on
    // a FREE plan must not have the agent loop silently gated when FREE locks).
    // A Klorn Teams seat counts (org/effective-tier.ts); one batch lookup,
    // none while TEAMS_ENABLED is off.
    const plans = await effectivePlansOrOwn(users);
    const userPlanMap = new Map(
      users.map((u) => [u.id, { plan: plans.get(u.id) ?? "FREE", role: u.role }]),
    );
    const lastActiveMap = new Map<string, Date | null>(
      latestDevices.map((row) => [row.userId, row._max.lastActiveAt ?? null]),
    );

    // Filter users that are due for a run
    const usersToRun: Array<{ userId: string; mode: AgentMode }> = [];
    let idleSkipped = 0;
    for (const config of configs) {
      const cfg = config as unknown as Record<string, unknown>;
      const userEntry = userPlanMap.get(config.userId);
      // Opt-in + plan gating + AUTO downgrade live in one shared helper
      // (agent-eligibility.ts) so the scheduler and POST /run-now never drift.
      // Opt-in is explicit here: a missing flag means OFF (classify-only default).
      // effective-tier: resolved (userPlanMap holds effectivePlansOrOwn)
      const eligibility = resolveAgentEligibility({
        autonomousAgent: cfg.autonomousAgent as boolean | null | undefined,
        agentMode: cfg.agentMode,
        plan: userEntry?.plan || "FREE",
        role: userEntry?.role,
        optIn: "explicit",
      });
      if (!eligibility.ok) continue;

      // Idle-user gating: don't burn shared free-tier quota on accounts that
      // haven't touched the app in `AGENT_IDLE_THRESHOLD_MS`. Mostly catches
      // abandoned signups but also gracefully handles users on vacation.
      if (isUserIdleForAgent(lastActiveMap.get(config.userId), { now })) {
        idleSkipped++;
        continue;
      }

      const intervalMs = ((cfg.agentIntervalMin as number) || 5) * 60 * 1000;
      const lastRun = lastRunTime.get(config.userId) || 0;
      if (now - lastRun < intervalMs - 30_000) continue;

      lastRunTime.set(config.userId, now);
      usersToRun.push({ userId: config.userId, mode: eligibility.mode });
    }
    if (idleSkipped > 0) {
      console.log(
        `[AGENT] Skipped ${idleSkipped} idle user(s) this tick (no activity in last ${Math.round(
          AGENT_IDLE_THRESHOLD_MS / 3600_000,
        )}h)`,
      );
    }

    // Run in parallel with concurrency limit (not sequential)
    for (let i = 0; i < usersToRun.length; i += CONCURRENCY_LIMIT) {
      // A hand-over waits for this tick: leave the rest to the next process.
      if (!mayStartBackgroundWork()) return;
      const batch = usersToRun.slice(i, i + CONCURRENCY_LIMIT);
      await Promise.allSettled(
        batch.map(({ userId, mode }) =>
          runAgentForUser(userId, mode).catch((err) => {
            logLlmFailure("[AGENT] Unhandled error", err, { level: "error", ids: { userId } });
            captureLlmFailure("[AGENT] Unhandled error", err, {
              tags: { scope: "agent.run", userId },
            });
          }),
        ),
      );
    }
  } catch (err) {
    logDbFailure("[AGENT] Scheduler error", err, { level: "error" });
    captureDbFailure("[AGENT] Scheduler error", err, { tags: { scope: "agent.scheduler" } });
  }
}

/** Start the autonomous agent scheduler */
export function startAutonomousAgent() {
  if (intervalId) return;

  if (!hasLlmProvider()) {
    console.log("[AGENT] Autonomous agent disabled — no LLM configured");
    // Off by design (self-host without an LLM) — report it as disabled so
    // the scheduler health check doesn't page about a loop that should not run.
    markSchedulerDisabled("autonomous-agent");
    return;
  }

  console.log("[AGENT] Autonomous agent started (checking every 60s)");
  registerScheduler("autonomous-agent", CHECK_INTERVAL_MS);

  // First run after 30 seconds. Track the handle so stop() can cancel it
  // during the boot window (otherwise a deferred tick fires after shutdown).
  firstRunTimer = setTimeout(
    newWork(() => {
      firstRunTimer = null;
      void track("autonomous-agent", runAutonomousAgent());
    }),
    30_000,
  );
  firstRunTimer.unref?.();

  // Check every minute, respects per-user intervals
  intervalId = setInterval(newWork(runAutonomousAgent), CHECK_INTERVAL_MS);
}

/** Stop the autonomous agent */
export function stopAutonomousAgent() {
  if (firstRunTimer) {
    clearTimeout(firstRunTimer);
    firstRunTimer = null;
  }
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    console.log("[AGENT] Autonomous agent stopped");
  }
}
