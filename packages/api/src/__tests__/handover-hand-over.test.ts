/**
 * The hand-over between two processes, each case the update script can meet.
 * Two processes are two copies of the modules (vi.resetModules) on one lease.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeaseStore } from "../scheduler-lease-store.js";

const queue = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
const jobs = vi.hoisted(() => ({ start: vi.fn(async () => {}), stop: vi.fn() }));
const captured = vi.hoisted(() => vi.fn());
vi.mock("../mail/send-queue.js", () => ({
  startSendQueue: queue.start,
  stopSendQueue: queue.stop,
}));
vi.mock("../handover/schedulers.js", () => ({
  startSchedulers: jobs.start,
  stopSchedulers: jobs.stop,
}));
vi.mock("../sentry.js", () => ({ captureError: captured }));

/** The row, with the rules of the SQL store (its own tests run on Postgres). */
function leaseRow() {
  let row: { holderId: string | null; expiresAt: number } | null = null;
  let down = false;
  const up = () => {
    if (down) throw new Error("no database");
  };
  const store: LeaseStore = {
    async acquire(_name, holderId, ttlMs) {
      up();
      const free = !row || row.holderId === null || row.holderId === holderId;
      if (free || (row && row.expiresAt <= Date.now())) {
        row = { holderId, expiresAt: Date.now() + ttlMs };
        return { acquired: true, tookOverFrom: null };
      }
      return { acquired: false, holderId: row?.holderId ?? null, expiresAt: null };
    },
    async renew(_name, holderId, ttlMs) {
      up();
      if (row?.holderId !== holderId) return false;
      row = { holderId, expiresAt: Date.now() + ttlMs };
      return true;
    },
    async release(_name, holderId) {
      up();
      if (row?.holderId !== holderId) return false;
      row = { holderId: null, expiresAt: Date.now() };
      return true;
    },
  };
  const read = async () => {
    up();
    return row && { holderId: row.holderId, current: !!row.holderId && row.expiresAt > Date.now() };
  };
  return {
    store,
    read,
    holder: () => row?.holderId,
    setDown: (value: boolean) => {
      down = value;
    },
  };
}

type Row = ReturnType<typeof leaseRow>;

async function newProcess(row: Row, host: string) {
  vi.resetModules();
  const { createHandOver } = await import("../handover/hand-over.js");
  const { createLiveLease } = await import("../handover/live-lease.js");
  const role = await import("../handover/role.js");
  const work = await import("../handover/running-work.js");
  const lease = createLiveLease({
    onLost: () => handOver.lostLease(),
    store: row.store,
    read: row.read,
    holder: host,
  });
  const handOver = createHandOver({ lease: () => lease, brake: false });
  return {
    ...handOver,
    role: () => role.currentRole()?.name,
    mayStart: role.mayStartBackgroundWork,
    track: work.track,
  };
}

async function settled<T>(work: Promise<T>, ms = 1_000): Promise<T> {
  await vi.advanceTimersByTimeAsync(ms);
  return work;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a hand-over that goes well", () => {
  it("keeps exactly one process live, and never forces held mail out", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "old");
    await settled(old.boot("live"));
    const next = await newProcess(row, "new");
    await settled(next.boot("standby"));
    expect([old.role(), next.role()]).toEqual(["live", "standby"]);
    expect(next.mayStart()).toBe(false);
    expect(queue.start).toHaveBeenCalledTimes(1);

    expect(await settled(next.takeOver())).toMatchObject({
      live: false,
      reason: "another_is_live",
    });
    expect(await settled(old.stopBackground(90_000))).toMatchObject({ stopped: true });
    expect([old.role(), next.role()]).toEqual(["stopped", "standby"]);
    expect(await settled(next.takeOver())).toEqual({ live: true, role: "live" });
    expect([old.role(), next.role()]).toEqual(["stopped", "live"]);
    expect(old.mayStart()).toBe(false);
    expect(queue.start.mock.calls).toEqual([[{ keepUndoTimes: true }], [{ keepUndoTimes: true }]]);
  });

  it("answers the same order twice the same way", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "old");
    await settled(old.boot("live"));
    await settled(old.stopBackground(1_000));
    expect(await settled(old.stopBackground(1_000))).toMatchObject({ stopped: true });
    const next = await newProcess(row, "new");
    await settled(next.boot("standby"));
    await settled(next.takeOver());
    expect(await settled(next.takeOver())).toEqual({ live: true, role: "live" });
    expect(jobs.start).toHaveBeenCalledTimes(2);
  });
});

describe("the old process cannot end its work in time", () => {
  it("says what still runs, keeps the new one out, and works again when told to", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "old");
    await settled(old.boot("live"));
    let end!: () => void;
    void old.track(
      "user-cycle",
      new Promise<void>((resolve) => {
        end = resolve;
      }),
    );
    const answer = await settled(old.stopBackground(5_000), 6_000);
    expect(answer).toMatchObject({ stopped: false, reason: "still_running", role: "stopping" });
    expect(answer).toMatchObject({ running: [{ name: "user-cycle" }] });

    const next = await newProcess(row, "new");
    await settled(next.boot("standby"));
    expect(await settled(next.takeOver())).toMatchObject({ live: false });

    expect(await settled(old.takeOver())).toEqual({ live: true, role: "live" });
    expect(old.mayStart()).toBe(true);
    expect(jobs.start).toHaveBeenCalledTimes(2);
    end();
  });

  it("goes back at once when the order comes during the wait", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "old");
    await settled(old.boot("live"));
    let end!: () => void;
    void old.track(
      "sweep",
      new Promise<void>((resolve) => {
        end = resolve;
      }),
    );
    const stopping = old.stopBackground(60_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await settled(old.takeOver())).toEqual({ live: true, role: "live" });
    end();
    expect(await settled(stopping)).toMatchObject({ stopped: false, reason: "ordered_to_start" });
    expect(old.role()).toBe("live");
    expect(row.holder()).toBe("old");
  });

  it("does not say stopped when the database did not take the release", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "old");
    await settled(old.boot("live"));
    row.setDown(true);
    expect(await settled(old.stopBackground(1_000))).toMatchObject({
      stopped: false,
      reason: "database",
    });
    row.setDown(false);
    expect(await settled(old.takeOver())).toEqual({ live: true, role: "live" });
  });
});

describe("the script dies between the stop and the take-over", () => {
  it("leaves both without background work, and reports it once after two minutes", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "old");
    await settled(old.boot("live"));
    const next = await newProcess(row, "new");
    await settled(next.boot("standby"));
    await settled(old.stopBackground(1_000));
    captured.mockClear();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(captured).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect([old.role(), next.role()]).toEqual(["stopped", "standby"]);
    // Once from each of the two.
    expect(captured.mock.calls.map(([err]) => (err as Error).message)).toEqual([
      "no API process is live",
      "no API process is live",
    ]);
  });
});

describe("restarts", () => {
  it("a new version that took over goes on after its own restart, though it began as a standby", async () => {
    const row = leaseRow();
    const next = await newProcess(row, "new");
    await settled(next.boot("standby"));
    await settled(next.takeOver());
    await settled(next.beforeExit(1_000));
    const again = await newProcess(row, "new");
    await settled(again.boot("standby"));
    expect(again.role()).toBe("live");
  });

  it("the old machine, back after a restart, does not become live beside the new one", async () => {
    const row = leaseRow();
    const next = await newProcess(row, "new");
    await settled(next.boot("standby"));
    await settled(next.takeOver());
    const old = await newProcess(row, "old");
    const booting = old.boot("live");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await booting;
    expect([old.role(), next.role()]).toEqual(["standby", "live"]);
  });

  it("a replaced container waits seconds, not the whole lease, for the one that left", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "container-1");
    await settled(old.boot("live"));
    await settled(old.beforeExit(1_000));
    const next = await newProcess(row, "container-2");
    const booting = next.boot("live");
    await vi.advanceTimersByTimeAsync(11_000);
    await booting;
    expect(next.role()).toBe("live");
  });

  it("stops its work when another process holds the lease", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "old");
    await settled(old.boot("live"));
    // The machine slept past the lease, and another one took over meanwhile.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await row.store.acquire("api-live", "new", 120_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(old.role()).toBe("stopped");
    expect(jobs.stop).toHaveBeenCalledTimes(1);
  });

  it("keeps working through a database that does not answer for a while", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "old");
    await settled(old.boot("live"));
    row.setDown(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    row.setDown(false);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(old.role()).toBe("live");
  });
});

describe("the exit", () => {
  it("waits for a person's own action, then leaves", async () => {
    const row = leaseRow();
    const old = await newProcess(row, "old");
    await settled(old.boot("live"));
    let end!: () => void;
    void old.track(
      "bulk-move",
      new Promise<void>((resolve) => {
        end = resolve;
      }),
      "request",
    );
    let left = false;
    void old.beforeExit(60_000).then(() => {
      left = true;
    });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(left).toBe(false);
    end();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(left).toBe(true);
  });
});
