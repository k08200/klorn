import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runningWork, track, whenIdle } from "../handover/running-work.js";
import { newWork } from "../work-context.js";

function open() {
  let end!: () => void;
  let fail!: (err: Error) => void;
  const work = new Promise<void>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  return { work, end, fail };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("what still runs", () => {
  it("counts work until it ends, and passes its failure on", async () => {
    const a = open();
    const tracked = track("sync", a.work);
    await vi.advanceTimersByTimeAsync(40);
    expect(runningWork("background")).toEqual([{ name: "sync", forMs: 40 }]);
    expect(runningWork("request")).toEqual([]);
    a.fail(new Error("down"));
    await expect(tracked).rejects.toThrow("down");
    expect(runningWork()).toEqual([]);
  });

  it("counts a scheduler tick that returns a promise", async () => {
    const a = open();
    newWork(async function checkMail() {
      await a.work;
    })();
    expect(runningWork("background").map(({ name }) => name)).toEqual(["checkMail"]);
    a.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(runningWork()).toEqual([]);
  });

  it("is idle only when nothing follows a moment later", async () => {
    const first = open();
    const second = open();
    // Sorting a mail ends, and a moment later its draft starts.
    void track("sort", first.work).then(() => {
      setTimeout(() => void track("draft", second.work), 100);
    });
    let idle: boolean | undefined;
    void whenIdle("background", 60_000).then((value) => {
      idle = value;
    });
    first.end();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(idle).toBeUndefined();
    second.end();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(idle).toBe(true);
  });

  it("gives up at its limit, and does not wait for a person's own action", async () => {
    const mine = open();
    void track("bulk-move", mine.work, "request");
    const background = whenIdle("background", 1_000);
    await vi.advanceTimersByTimeAsync(300);
    expect(await background).toBe(true);
    const all = whenIdle(undefined, 1_000);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(await all).toBe(false);
    mine.end();
  });
});
