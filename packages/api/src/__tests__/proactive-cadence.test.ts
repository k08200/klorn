/**
 * PROACTIVE_CHECK_INTERVAL_MS: the default (the tick) keeps the checks on every
 * tick with no clock compare; a wider interval runs them once per interval per
 * user, so a host paying for outbound traffic can cut their queries.
 */
import { describe, expect, it } from "vitest";
import { createProactiveCadence } from "../proactive-cadence.js";

describe("createProactiveCadence", () => {
  it("runs on every tick at the default interval, even a tick that lands early", () => {
    const cadence = createProactiveCadence(60_000, 60_000);
    const due = [0, 59_990, 119_000, 120_000].map((t) => cadence.isDue("u1", t));
    expect(due).toEqual([true, true, true, true]);
    expect(cadence.lastRunAt.size).toBe(0);
  });

  it("runs once per interval per user when the interval is wider than the tick", () => {
    const cadence = createProactiveCadence(300_000, 60_000);
    const ticks = [0, 60_000, 120_000, 180_000, 240_000, 300_000, 360_000];
    expect(ticks.map((t) => cadence.isDue("u1", t))).toEqual([
      true,
      false,
      false,
      false,
      false,
      true,
      false,
    ]);
    // Each user keeps their own clock.
    expect(cadence.isDue("u2", 60_000)).toBe(true);
    expect(cadence.isDue("u2", 120_000)).toBe(false);
  });
});
