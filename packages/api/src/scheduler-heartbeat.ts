/**
 * Scheduler heartbeat registry.
 *
 * Every in-process scheduler (setInterval loop) registers here on start and
 * records a tick each time its loop fires. `GET /api/health/schedulers`
 * surfaces the registry so an external uptime monitor can alert when a loop
 * goes silent — the failure mode this closes is "the dyno slept / the import
 * failed / the event loop wedged and nobody noticed until a briefing was
 * missed" (see routes/cron.ts for the documented dogfood incident).
 *
 * Registration counts as the first heartbeat: most schedulers delay their
 * first tick (30s for imap/autonomous-agent, 5min for
 * pattern-learner), so a boot must start in a healthy state.
 */

// Type-only on purpose: src/__tests__/setup.ts imports this module, and a
// runtime import here would preload the judge check (and Sentry) into every
// test file before its vi.mock calls register. index.ts injects the value.
import type { PublicJudgeHealth } from "./judge/judge-fallback-check.js";

/**
 * Names every scheduler that index.ts starts when BACKGROUND_AGENTS_DISABLED
 * is off. An expected name that never registers is reported as missing —
 * this is the only external signal when a dynamic import fails at startup
 * (pattern-learner's failure is otherwise swallowed).
 */
export const EXPECTED_SCHEDULERS = [
  "background-agent",
  "reminder",
  "automation",
  "imap",
  "outlook",
  "autonomous-agent",
  "pattern-learner",
  "log-retention",
  "html-body-prune",
  "storage-purge",
  "drive-summary",
  "drive-google-refresh",
  "data-wipe",
  "org-audit-retention",
  "quote-request-read-retention",
  "slack-episodes",
  "kakao-import",
] as const;

export type SchedulerName = (typeof EXPECTED_SCHEDULERS)[number];

/**
 * A scheduler is stale after 3 missed intervals, but never sooner than 120s:
 * 3x the reminder scheduler's 30s interval is 90s, which a deploy restart or
 * a long event-loop pause would trip — the floor keeps one-off hiccups from
 * paging while still catching a genuinely dead loop within minutes.
 */
const MIN_STALE_THRESHOLD_MS = 120_000;

/**
 * Missing schedulers do not fail the health check while the process is this
 * young — index.ts starts schedulers via dynamic imports after listen(), so
 * there is a legitimate window where the registry is still filling in.
 */
const STARTUP_GRACE_MS = 120_000;
/** How long the process that answers may be without the background work. */
const NOT_LIVE_LIMIT_MS = 120_000;

interface SchedulerState {
  intervalMs: number;
  lastSeenAt: number;
  disabled: boolean;
}

export interface SchedulerHealthEntry {
  name: string;
  intervalMs: number;
  lastSeenAt: number;
  staleAfterMs: number;
  stale: boolean;
  disabled: boolean;
}

export interface SchedulerHealth {
  ok: boolean;
  inStartupGrace: boolean;
  schedulers: SchedulerHealthEntry[];
  missing: string[];
}

const registry = new Map<string, SchedulerState>();

export function registerScheduler(name: SchedulerName, intervalMs: number, now = Date.now()): void {
  registry.set(name, { intervalMs, lastSeenAt: now, disabled: false });
}

/**
 * Mark a scheduler as off by design (e.g. autonomous-agent when no LLM is
 * configured on a self-hosted install). It shows up in the report but is
 * never stale and never missing — the alternative is a permanent false alarm.
 */
export function markSchedulerDisabled(name: SchedulerName, now = Date.now()): void {
  registry.set(name, { intervalMs: 0, lastSeenAt: now, disabled: true });
}

/** No-op for unregistered names: a tick without a registration is a bug in
 *  the scheduler's start function, and inventing an interval here would just
 *  mask it with a made-up staleness threshold. */
export function recordSchedulerTick(name: SchedulerName, now = Date.now()): void {
  const state = registry.get(name);
  if (!state) return;
  registry.set(name, { ...state, lastSeenAt: now });
}

export function getSchedulerHealth(
  opts: { now?: number; uptimeMs?: number } = {},
): SchedulerHealth {
  const now = opts.now ?? Date.now();
  const uptimeMs = opts.uptimeMs ?? process.uptime() * 1000;
  const inStartupGrace = uptimeMs < STARTUP_GRACE_MS;

  const schedulers = [...registry.entries()].map(([name, state]): SchedulerHealthEntry => {
    const staleAfterMs = Math.max(3 * state.intervalMs, MIN_STALE_THRESHOLD_MS);
    return {
      name,
      intervalMs: state.intervalMs,
      lastSeenAt: state.lastSeenAt,
      staleAfterMs,
      stale: !state.disabled && now - state.lastSeenAt > staleAfterMs,
      disabled: state.disabled,
    };
  });

  const missing = EXPECTED_SCHEDULERS.filter((name) => !registry.has(name));
  const ok = schedulers.every((s) => !s.stale) && (missing.length === 0 || inStartupGrace);

  return { ok, inStartupGrace, schedulers, missing };
}

/** Test helper — the registry is module-level state. */
export function resetSchedulerHeartbeats(): void {
  registry.clear();
}

export interface SchedulerHealthReport {
  statusCode: 200 | 503;
  body: {
    /** "not_live": this process has not done the background work for a while. */
    status: "ok" | "stale" | "disabled" | "not_live";
    /** handover/role.ts; left out while API_START_ROLE is unset. */
    role?: string;
    inStartupGrace?: boolean;
    schedulers?: SchedulerHealthEntry[];
    missing?: string[];
    /**
     * LLM judge fallback status (#1572), from the last DB-backed check. This
     * endpoint is PUBLIC, so only a coarse status + aggregate ratio (null below
     * the minimum sample) — no error text, no volumes. The top error lives on
     * the admin-only GET /api/admin/judge-health. Informational: it does not
     * change the status code, which stays scheduler liveness. Omitted when the
     * read failed — the liveness answer must not depend on it.
     */
    judge?: PublicJudgeHealth;
  };
}

/**
 * Response builder for GET /api/health/schedulers, kept here so it is
 * unit-testable — index.ts starts listening at import time and cannot be
 * loaded in a test.
 */
export function buildSchedulerHealthReport(opts: {
  disabled: boolean;
  now?: number;
  uptimeMs?: number;
  /** getPublicJudgeHealth() — injected by index.ts (see the import note). */
  judge?: PublicJudgeHealth;
  /** currentRole() */
  role?: { name: string; forMs: number } | null;
}): SchedulerHealthReport {
  const { judge, role } = opts;
  const named = role ? { role: role.name } : {};
  if (role && role.name !== "live") {
    // A hand-over passes through this in seconds. Longer, with requests still
    // coming here, means that it broke off and nobody checks mail.
    const tooLong = role.forMs > NOT_LIVE_LIMIT_MS;
    return {
      statusCode: tooLong ? 503 : 200,
      body: { status: tooLong ? "not_live" : "ok", ...named, ...(judge ? { judge } : {}) },
    };
  }
  if (opts.disabled) {
    return { statusCode: 200, body: { status: "disabled", ...named, ...(judge ? { judge } : {}) } };
  }
  // The schedulers began with the role, not with the process.
  const uptimeMs = opts.uptimeMs ?? role?.forMs;
  const health = getSchedulerHealth({ now: opts.now, uptimeMs });
  return {
    statusCode: health.ok ? 200 : 503,
    body: {
      status: health.ok ? "ok" : "stale",
      ...named,
      inStartupGrace: health.inStartupGrace,
      schedulers: health.schedulers,
      missing: health.missing,
      ...(judge ? { judge } : {}),
    },
  };
}

/** The brake of all background work. It must hold however "on" is written. */
export function isBackgroundAgentsDisabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.BACKGROUND_AGENTS_DISABLED ?? "").trim().toLowerCase(),
  );
}
