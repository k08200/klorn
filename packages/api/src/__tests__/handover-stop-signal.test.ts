import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _resetRoleForTests, setRole } from "../handover/role.js";
import {
  BackgroundStoppedError,
  endIfBrokenOff,
  endIfStopping,
  finishAlways,
  OPEN_CALL_GRACE_MS,
  openCallSignal,
  stoppable,
  untilBrokenOff,
  waitOrStop,
  withStop,
} from "../handover/stop-signal.js";
import { endReadsOnStop } from "../mail/google-reads.js";

const never = () => new Promise<never>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  _resetRoleForTests();
});
afterEach(() => {
  vi.useRealTimers();
  _resetRoleForTests();
});

describe("a stop order", () => {
  it("ends background work at its next check, and open calls a moment later", async () => {
    const mails: number[] = [];
    const pass = stoppable(async () => {
      for (const mail of [1, 2, 3]) {
        endIfStopping();
        mails.push(mail);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    });
    const ended = expect(pass).rejects.toBeInstanceOf(BackgroundStoppedError);
    const call = stoppable(() => untilBrokenOff(never()));
    const broken = expect(call).rejects.toBeInstanceOf(BackgroundStoppedError);
    let brokenAt = 0;
    const from = Date.now();
    call.catch(() => {
      brokenAt = Date.now() - from;
    });
    setRole("stopping");
    await vi.advanceTimersByTimeAsync(OPEN_CALL_GRACE_MS);
    await ended;
    await broken;
    expect(mails).toEqual([1]);
    expect(brokenAt).toBe(OPEN_CALL_GRACE_MS);
  });

  it("lets an open call answer within that moment", async () => {
    const call = stoppable(() =>
      untilBrokenOff(new Promise((resolve) => setTimeout(() => resolve("answer"), 1_000))),
    );
    setRole("stopping");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await call).toBe("answer");
  });

  it("never reaches a person's request or what must be finished", async () => {
    setRole("stopping");
    await vi.advanceTimersByTimeAsync(OPEN_CALL_GRACE_MS);
    expect(() => endIfStopping()).not.toThrow();
    expect(openCallSignal()).toBeUndefined();
    stoppable(() => {
      expect(() => endIfStopping()).toThrow(BackgroundStoppedError);
      expect(() => endIfBrokenOff()).toThrow(BackgroundStoppedError);
      finishAlways(() => {
        expect(() => endIfStopping()).not.toThrow();
        expect(openCallSignal()).toBeUndefined();
      });
    });
  });

  it("holds for the work begun before it, not for what begins after the take-over", async () => {
    let check = () => {};
    stoppable(() => {
      const signal = openCallSignal();
      check = () => expect(signal?.aborted).toBe(true);
    });
    setRole("stopping");
    setRole("live");
    stoppable(() => expect(() => endIfStopping()).not.toThrow());
    await vi.advanceTimersByTimeAsync(OPEN_CALL_GRACE_MS);
    check();
    stoppable(() => expect(() => endIfBrokenOff()).not.toThrow());
  });

  it("cuts a wait short, and joins another signal", async () => {
    const waited = stoppable(() => waitOrStop(60_000));
    const own = new AbortController();
    const both = stoppable(() => withStop(own.signal));
    setRole("stopping");
    await waited;
    expect(both.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(OPEN_CALL_GRACE_MS);
    expect(both.aborted).toBe(true);
  });
});

describe("a mailbox client during a stop", () => {
  const client = () => {
    const request = vi.fn((_options: { method?: string; signal?: AbortSignal }) => never());
    return { request, wrapped: endReadsOnStop({ request } as never) };
  };

  it("breaks off a read", async () => {
    const { request, wrapped } = client();
    const read = stoppable(() => wrapped.request({ url: "https://example.com/m" }));
    const broken = expect(read).rejects.toBeInstanceOf(BackgroundStoppedError);
    setRole("stopping");
    await vi.advanceTimersByTimeAsync(OPEN_CALL_GRACE_MS);
    await broken;
    expect(request.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  });

  it("leaves a send that has begun alone", async () => {
    const { request, wrapped } = client();
    let settled = false;
    const sending = stoppable(() =>
      wrapped.request({ url: "https://example.com/send", method: "POST" }),
    );
    void sending.finally(() => {
      settled = true;
    });
    setRole("stopping");
    await vi.advanceTimersByTimeAsync(OPEN_CALL_GRACE_MS * 2);
    expect(settled).toBe(false);
    expect(request.mock.calls[0]?.[0].signal).toBeUndefined();
  });
});
