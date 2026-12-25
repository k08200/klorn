import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import type { OutgoingMail } from "./compose";
import { type HeldApi, type HeldEnd, HeldSends, isHeld } from "./held-send";

const MAIL: OutgoingMail = { kind: "new", to: "a@b.example", subject: "S", body: "B", from: null };
const ANSWER = {
  held: true,
  outboxId: "o1",
  sendAt: "2020-01-01T00:00:00Z",
  delaySeconds: 10,
} as const;
const httpError = (status: number) => new ApiError("http", status, "x", null);

function setup(api: Partial<HeldApi>) {
  let now = 0;
  const statusAt: number[] = [];
  const store = new HeldSends(
    () => ({
      status: async (id) => {
        statusAt.push(now);
        return (api.status ?? (() => Promise.reject(httpError(500))))(id);
      },
      cancel: api.cancel ?? (async () => ({ cancelled: true }) as never),
    }),
    async (ms) => {
      now += ms;
    },
    () => now,
  );
  const owner = { onSent: vi.fn(), onBack: vi.fn() };
  const end = new Promise<HeldEnd>((done) => {
    queueMicrotask(() => store.hold(ANSWER, MAIL, owner, done));
  });
  return { store, owner, end, statusAt };
}
const status = (s: string, extra = {}) =>
  vi.fn(async () => ({ status: s, sendAt: "", errorCode: null, result: null, ...extra }) as never);

describe("held sends", () => {
  it("knows a 202 from a sent answer", () => {
    expect(isHeld(ANSWER)).toBe(true);
    expect(isHeld({ success: true })).toBe(false);
    expect(isHeld(null)).toBe(false);
  });

  it("asks only after the hold, by this phone's clock, and hands over the server's result", async () => {
    const { end, owner, statusAt } = setup({
      status: status("SENT", { result: { messageId: "m" } }),
    });
    expect(await end).toEqual({ kind: "sent", result: { messageId: "m" } });
    expect(statusAt[0]).toBeGreaterThanOrEqual(10_000);
    expect(owner.onSent).toHaveBeenCalledWith(MAIL);
    expect(owner.onBack).not.toHaveBeenCalled();
  });

  it.each([
    ["FAILED", null, "failed"],
    ["FAILED", "OUTCOME_UNKNOWN", "unknown"],
    ["CANCELLED", null, "cancelled"],
    // Still being sent after the last ask: not "sent".
    ["SENDING", null, "unknown"],
  ])("%s %s ends as %s, and the text is given back", async (s, errorCode, kind) => {
    const { end, owner } = setup({ status: status(s, { errorCode }) });
    expect((await end).kind).toBe(kind);
    expect(owner.onSent).not.toHaveBeenCalled();
    expect(owner.onBack).toHaveBeenCalledWith(MAIL);
  });

  it("keeps asking through errors, but a 404 is unknown", async () => {
    let n = 0;
    const flaky = setup({
      status: async () => {
        n += 1;
        if (n < 3) throw httpError(503);
        return { status: "SENT", sendAt: "", errorCode: null, result: null } as never;
      },
    });
    expect((await flaky.end).kind).toBe("sent");
    const gone = setup({ status: () => Promise.reject(httpError(404)) });
    expect((await gone.end).kind).toBe("unknown");
    expect(gone.statusAt).toHaveLength(1);
  });

  it("cancel: 409 says too late and is not a cancel; another error leaves it held", async () => {
    for (const [code, problem, phase] of [
      [409, "tooLate", "leaving"],
      [500, "cancelFailed", "held"],
    ] as const) {
      const store = new HeldSends(
        () => ({ status: status("HELD"), cancel: () => Promise.reject(httpError(code)) }),
        () => new Promise(() => {}),
        () => 0,
      );
      const owner = { onSent: vi.fn(), onBack: vi.fn() };
      store.hold(ANSWER, MAIL, owner, null);
      await store.cancel("o1");
      expect(store.get("o1")).toMatchObject({ problem, phase, cancelling: false });
      expect(owner.onBack).not.toHaveBeenCalled();
    }
  });
});
