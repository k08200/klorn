/**
 * Immediate agent trigger when an incoming email lands in an actionable tier
 * (PUSH or QUEUE). Bypasses the 5-minute autonomous-agent-scheduler cron so
 * a meeting request the user just received turns into a PendingAction in
 * seconds, not minutes.
 *
 * Debounced per user to keep LLM cost bounded: at most one agent run per
 * user inside DEBOUNCE_MS, no matter how many actionable emails arrive in
 * that window. The agent itself walks the recent-emails context, so a single
 * run handles every recently arrived email together.
 *
 * SHADOW mode is still honored — the agent runs in whatever mode the user
 * configured. SHADOW callers create PendingActions silently (no notification)
 * but they still appear in the decision queue, which is the desired behavior.
 */

import { prisma } from "../db.js";
import { track } from "../handover/running-work.js";
import { stoppable } from "../handover/stop-signal.js";
import type { PocTier } from "../judge/poc-judge.js";
import { logLlmFailure } from "../llm/report-llm-failure.js";
import { effectiveTier } from "../org/effective-tier.js";
import { resolveAgentEligibility } from "./agent-eligibility.js";
import { runAgentForUser } from "./autonomous-agent.js";

const DEBOUNCE_MS = 60_000;
const BASE_ACTIONABLE_TIERS: ReadonlySet<PocTier> = new Set<PocTier>(["PUSH", "QUEUE"]);

/**
 * Whether an AUTO-tiered email may wake the autonomous agent. Opt-in, default
 * OFF: while off, AUTO stays classify-only exactly as before (per POC scope).
 *
 * Turning it on is safe by construction — it does not add a new execution path,
 * it only lets an AUTO-tiered arrival trigger the SAME agent that PUSH/QUEUE
 * already do, and the agent applies its own AUTO-mode risk gating: only LOW-risk
 * reversible tools (mark_read / classify / briefing) auto-execute; archive,
 * delete and send are HIGH/MEDIUM and are converted to approval proposals
 * (agent-logic.ts getToolRisk), and the agent only runs in AUTO mode when the
 * user has explicitly enabled it. The AUTO tier itself is confidence-calibrated
 * via the ontology auto.confidence knob. Read at call time so the flag is
 * togglable without a restart and overridable in tests.
 */
function isAutoTierExecutionEnabled(): boolean {
  return process.env.AUTO_TIER_EXECUTION === "true";
}

function isActionableTier(tier: PocTier): boolean {
  if (BASE_ACTIONABLE_TIERS.has(tier)) return true;
  if (tier === "AUTO") return isAutoTierExecutionEnabled();
  return false;
}

const lastTriggerAt = new Map<string, number>();

export function scheduleAgentForActionableEmail(userId: string, tier: PocTier): void {
  if (!isActionableTier(tier)) return;

  const now = Date.now();
  const previous = lastTriggerAt.get(userId);
  if (previous !== undefined && now - previous < DEBOUNCE_MS) return;
  lastTriggerAt.set(userId, now);

  const later = new Promise<void>((resolve) => setImmediate(resolve));
  void track(
    "agent-for-mail",
    later.then(() => stoppable(() => runAgentForActionableEmail(userId))),
  ).catch((err) => {
    logLlmFailure("[AGENT] Immediate trigger failed", err, { ids: { userId } });
  });
}

async function runAgentForActionableEmail(userId: string): Promise<void> {
  const [config, user] = await Promise.all([
    prisma.automationConfig.findUnique({
      where: { userId },
      select: { agentMode: true, autonomousAgent: true },
    }) as Promise<{ agentMode?: string; autonomousAgent?: boolean } | null>,
    prisma.user.findUnique({ where: { id: userId }, select: { plan: true, role: true } }),
  ]);
  if (!user) return;

  // Same rule as run-now (agent-eligibility.ts). A no-config user intentionally
  // still runs in SUGGEST (default onboarding experience — see the dedicated
  // test); only an explicit opt-out or a plan without the agent blocks, and
  // AUTO needs the plan's AUTO mode. SUGGEST never auto-executes any tool.
  const eligibility = resolveAgentEligibility({
    autonomousAgent: config?.autonomousAgent,
    agentMode: config?.agentMode,
    plan: await effectiveTier({ id: userId, plan: user.plan }),
    role: user.role ?? undefined,
    optIn: "unless-off",
  });
  if (!eligibility.ok) return;
  await runAgentForUser(userId, eligibility.mode);
}

/** Test-only: clear in-memory debounce state between cases. */
export function __resetEmailActionTriggerState(): void {
  lastTriggerAt.clear();
}
