import { planIncludes } from "../billing/plan-policy.js";
import { type AgentMode, normalizeAgentMode } from "./agent-mode.js";

/**
 * Single source of truth for "may this user's agent run, and in which mode".
 * The scheduler, POST /run-now and the new-mail trigger (email-action-trigger.ts)
 * all call it so they cannot drift.
 *
 * - optIn "explicit": the agent runs only when `autonomousAgent === true`
 *   (a missing/null flag means OFF) — the scheduler's proactive loop.
 * - optIn "unless-off": only an explicit `false` blocks, so a user with no
 *   config row still gets the default SUGGEST run — a manual click.
 * - The plan must include `autonomous_agent` (ADMIN bypass via `role`); Free does
 *   not under the new plans (billing/plan-policy.ts).
 * - AUTO needs `agent_mode_auto`; otherwise it is downgraded to SUGGEST.
 */
export type AgentEligibility =
  | { ok: true; mode: AgentMode }
  | { ok: false; reason: "AGENT_OFF" | "PLAN_LACKS_AGENT" };

export interface AgentEligibilityInput {
  userId: string;
  autonomousAgent?: boolean | null;
  agentMode?: unknown;
  /** Effective plan (already resolved for Teams seats). */
  plan: string;
  role?: string;
  optIn: "explicit" | "unless-off";
}

export function resolveAgentEligibility({
  plan,
  ...input
}: AgentEligibilityInput): AgentEligibility {
  const { autonomousAgent, role, optIn, userId } = input;
  const holder = { userId, plan, role };
  const off = optIn === "explicit" ? autonomousAgent !== true : autonomousAgent === false;
  if (off) return { ok: false, reason: "AGENT_OFF" };
  if (!planIncludes(holder, "autonomous_agent")) {
    return { ok: false, reason: "PLAN_LACKS_AGENT" };
  }
  const requested = normalizeAgentMode(input.agentMode);
  const mode =
    requested === "AUTO" && !planIncludes(holder, "agent_mode_auto") ? "SUGGEST" : requested;
  return { ok: true, mode };
}
