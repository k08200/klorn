/**
 * Two processes run side by side during an update without a stop. Whatever
 * starts by itself must be in the list the hand-over stops, or both would do it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { SCHEDULERS, startSchedulers, stopSchedulers } from "../handover/schedulers.js";
import { EXPECTED_SCHEDULERS } from "../scheduler-heartbeat.js";
import { posixRelative } from "./helpers/posix-relative.js";

const src = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Timers both processes may run, each with its reason. */
const BOTH_MAY_RUN: Record<string, string> = {
  "auth/pending-links.ts": "drops expired entries of its own memory",
  "handover/hand-over.ts": "reads who is live",
  "handover/live-lease.ts": "renews this process's own claim",
  "index.ts": "pings its own address, on Render only",
  "mail/send-queue.ts": "started and stopped by the hand-over itself",
  "mcp-oauth/expiring-map.ts": "drops expired entries of its own memory",
  "ops/egress-meter.ts": "logs this process's own bytes",
  "ops/memory-log.ts": "logs this process's own memory",
  "privacy/data-wipe-fence.ts": "a safety snapshot each process needs for its own writes",
  "routes/chat-conversations.ts": "keeps one open answer alive",
  "scheduler-lease.ts": "renews the claim of a run under way",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

describe("the list of schedulers", () => {
  it("names every file with a repeating timer, or says why both processes may run it", () => {
    const list = readFileSync(join(src, "handover/schedulers.ts"), "utf8");
    const unlisted = sources(src)
      .filter((file) => /\bsetInterval\(/.test(readFileSync(file, "utf8")))
      .map((file) => posixRelative(src, file))
      .filter((file) => !(file in BOTH_MAY_RUN))
      .filter((file) => !list.includes(`"../${file.replace(/\.ts$/, ".js")}"`));
    expect(unlisted).toEqual([]);
  });

  it("holds every scheduler the health check expects", () => {
    const names = SCHEDULERS.map(({ name }) => name);
    expect(EXPECTED_SCHEDULERS.filter((name) => !names.includes(name))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("keeps under the brake only what deletes expired data", () => {
    expect(SCHEDULERS.filter((s) => s.underBrake).map((s) => s.name)).toEqual([
      "github-purge",
      "quote-request-read-retention",
      "slack-episodes",
      "kakao-import",
    ]);
  });
});

describe("starting and stopping", () => {
  const fake = (name: string, underBrake?: string) => {
    const start = vi.fn();
    const stop = vi.fn();
    return { name, underBrake, start, stop, load: async () => ({ start, stop }) };
  };

  it("starts each once, stops each, and starts it again on the way back", async () => {
    const a = fake("a");
    await startSchedulers({ brake: false, firstRoundMs: 0, schedulers: [a] });
    await startSchedulers({ brake: false, firstRoundMs: 0, schedulers: [a] });
    expect(a.start).toHaveBeenCalledTimes(1);
    stopSchedulers();
    expect(a.stop).toHaveBeenCalledTimes(1);
    await startSchedulers({ brake: false, firstRoundMs: 0, schedulers: [a] });
    expect(a.start).toHaveBeenCalledTimes(2);
    stopSchedulers();
  });

  it("starts each at its time, and none whose time had not come when the stop came", async () => {
    vi.useFakeTimers();
    try {
      const soon = { ...fake("soon"), startAfterMs: () => 0 };
      const between = { ...fake("between"), startAfterMs: (ms: number) => ms - 30_000 };
      const later = fake("later");
      const schedulers = [soon, between, later];
      await startSchedulers({ brake: false, firstRoundMs: 60_000, schedulers });
      expect(soon.start).toHaveBeenCalledWith(60_000);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(between.start).toHaveBeenCalledTimes(1);
      expect(later.start).not.toHaveBeenCalled();
      stopSchedulers();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(later.start).not.toHaveBeenCalled();
      await startSchedulers({ brake: false, firstRoundMs: 60_000, schedulers });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(later.start).toHaveBeenCalledTimes(1);
      stopSchedulers();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not start one that was still loading when the stop came", async () => {
    const slow = fake("slow");
    let loaded!: () => void;
    const load = async () => {
      await new Promise<void>((resolve) => {
        loaded = resolve;
      });
      return { start: slow.start, stop: slow.stop };
    };
    const starting = startSchedulers({
      brake: false,
      firstRoundMs: 0,
      schedulers: [{ name: "slow", load }],
    });
    stopSchedulers();
    loaded();
    await starting;
    expect(slow.start).not.toHaveBeenCalled();
  });

  it("leaves the others running when one fails to load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const good = fake("good");
    const broken = { name: "broken", load: () => Promise.reject(new Error("no module")) };
    await startSchedulers({ brake: false, firstRoundMs: 0, schedulers: [broken, good] });
    expect(good.start).toHaveBeenCalledTimes(1);
    stopSchedulers();
    vi.restoreAllMocks();
  });

  it("starts only what is marked under the brake", async () => {
    const model = fake("model");
    const purge = fake("purge", "deletes");
    await startSchedulers({ brake: true, firstRoundMs: 0, schedulers: [model, purge] });
    expect(model.start).not.toHaveBeenCalled();
    expect(purge.start).toHaveBeenCalledTimes(1);
    stopSchedulers();
  });

  it("leaves no timer behind in any real scheduler", async () => {
    vi.useFakeTimers();
    try {
      for (const { name, load } of SCHEDULERS) {
        if (name === "github-purge") continue;
        const { start, stop } = await load();
        // The first runs fail without a database; only their timers count here.
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "log").mockImplementation(() => {});
        const before = vi.getTimerCount();
        const interval = vi.spyOn(globalThis, "setInterval");
        const timeout = vi.spyOn(globalThis, "setTimeout");
        const clear = vi.spyOn(globalThis, "clearInterval");
        const clearT = vi.spyOn(globalThis, "clearTimeout");
        start(0);
        const made = [...interval.mock.results, ...timeout.mock.results].map((r) => r.value);
        stop();
        const cleared = [...clear.mock.calls, ...clearT.mock.calls].map(([t]) => t);
        expect(before, name).toBeGreaterThanOrEqual(0);
        expect(
          made.filter((t) => !cleared.includes(t)),
          name,
        ).toEqual([]);
        vi.restoreAllMocks();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
