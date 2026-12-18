/**
 * Per-user gate for the rule-based proactive checks (PROACTIVE_CHECK_INTERVAL_MS).
 *
 * An interval no wider than the scheduler tick runs the checks on every tick,
 * exactly as before the knob existed: no timestamp is compared, so a tick that
 * lands a few milliseconds early is never skipped. A wider interval runs them
 * once per interval per user, from the first tick that sees the user.
 */
export function createProactiveCadence(intervalMs: number, tickMs: number) {
  const lastRunAt = new Map<string, number>();
  return {
    lastRunAt,
    isDue(userId: string, now: number): boolean {
      if (intervalMs <= tickMs) return true;
      const last = lastRunAt.get(userId);
      if (last !== undefined && now - last < intervalMs) return false;
      lastRunAt.set(userId, now);
      return true;
    },
  };
}
