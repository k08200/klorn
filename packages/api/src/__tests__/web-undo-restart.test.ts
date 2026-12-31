// Pins undoAfterRestart (packages/web/src/components/mail/held-send-result.ts):
// an Undo pressed while the server restarts.
import { describe, expect, it, vi } from "vitest";
import { undoAfterRestart, undoMustWait } from "../../../web/src/components/mail/held-send-result";

const AWAY = new TypeError("Failed to fetch");
const RESTARTING = new Error('API 503: {"error":"Klorn is restarting.","code":"RESTARTING"}');
const AT = "2026-12-31T00:00:20.000Z";
const state = (status: string, errorCode: string | null = null) => ({
  status: status as "HELD",
  errorCode,
  sendAt: status === "HELD" ? AT : null,
});

/** Each read takes the next answer; the last one stays. The clock moves with the waits. */
function run(answers: unknown[], cancels: unknown[] = [{}]) {
  let clock = 0;
  const next = (list: unknown[], i: number) => {
    const answer = list[Math.min(i, list.length - 1)];
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  let reads = 0;
  const cancel = vi.fn(() => next(cancels, cancel.mock.calls.length - 1));
  const result = undoAfterRestart({
    read: () => next(answers, reads++) as Promise<ReturnType<typeof state>>,
    cancel,
    wait: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  });
  return { result, cancel, clock: () => clock, reads: () => reads };
}

describe("an Undo carried over a restart", () => {
  it("is sent again by itself once the mail is held anew", async () => {
    const { result, cancel } = run([AWAY, RESTARTING, state("HELD")]);
    expect(await result).toEqual({ kind: "cancelled" });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("is not over when the leaving server refuses it a second time", async () => {
    const { result, cancel } = run([state("HELD"), AWAY, state("HELD")], [RESTARTING, {}]);
    expect(await result).toEqual({ kind: "cancelled" });
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("knows a cancel that arrived and only lost its answer", async () => {
    const { result, cancel } = run([AWAY, state("CANCELLED")]);
    expect(await result).toEqual({ kind: "cancelled" });
    expect(cancel).not.toHaveBeenCalled();
  });

  it("says sent only when the server says so", async () => {
    expect(await run([AWAY, state("SENDING"), state("SENT")]).result).toEqual({ kind: "sent" });
    const late = run([state("HELD"), state("SENT")], [new Error('API 409: {"error":"left"}')]);
    expect(await late.result).toEqual({ kind: "sent" });
  });

  it("gives the time back when the second Undo is refused", async () => {
    const { result, cancel } = run([state("HELD")], [new Error('API 500: {"error":"x"}')]);
    expect(await result).toEqual({ kind: "held", sendAt: AT });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("tells a mail that failed from one nobody knows about", async () => {
    expect(await run([state("FAILED", "SEND_FAILED")]).result).toEqual({ kind: "failed" });
    expect(await run([state("FAILED", "OUTCOME_UNKNOWN")]).result).toEqual({ kind: "unknown" });
    expect(await run([new Error("API 404: ")]).result).toEqual({ kind: "unknown" });
    expect(await run([new Error("API 401: ")]).result).toBeNull();
  });

  it("gives up after three minutes and never says cancelled", async () => {
    const { result, cancel, clock, reads } = run([AWAY]);
    expect(await result).toEqual({ kind: "unknown" });
    expect(clock()).toBe(180_000);
    expect(reads()).toBe(60);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("waits only for a server that is away", () => {
    for (const err of [AWAY, RESTARTING, new Error("API 502: "), new Error("API 503: ")]) {
      expect(undoMustWait(err)).toBe(true);
    }
    for (const err of [new Error("API 409: "), new Error("API 404: "), new Error("API 500: x")]) {
      expect(undoMustWait(err)).toBe(false);
    }
  });
});
