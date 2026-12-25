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

  it.each([
    "HELD",
    "SENDING",
  ])("%s: keeps asking for 10 minutes, never gives the text back meanwhile", async (s) => {
    let asks = 0;
    const slow = setup({
      status: async () => {
        asks += 1;
        // Far past the 41 s, with an error on the way.
        if (asks === 12) throw httpError(503);
        const done = asks === 20;
        expect(slow.owner.onBack).not.toHaveBeenCalled();
        if (asks > 1) expect(slow.store.get("o1")?.phase).toBe("leaving");
        return { status: done ? "SENT" : s, sendAt: "", errorCode: null, result: null } as never;
      },
    });
    expect((await slow.end).kind).toBe("sent");
    expect(slow.owner.onBack).not.toHaveBeenCalled();

    const stuck = setup({ status: status(s) });
    expect((await stuck.end).kind).toBe("unknown");
    const last = stuck.statusAt[stuck.statusAt.length - 1] ?? 0;
    expect(last).toBeGreaterThanOrEqual(10_000 + 10 * 60_000);
    expect(last).toBeLessThan(10_000 + 11 * 60_000);
  });

  it("asks at once when the app comes back, and starts its patience over", async () => {
    let now = 0;
    let asks = 0;
    const store = new HeldSends(
      () => ({
        status: async () => {
          asks += 1;
          if (asks < 3) throw httpError(503);
          return { status: "SENT", sendAt: "", errorCode: null, result: null } as never;
        },
        cancel: vi.fn(),
      }),
      // The hold passes; after it every timer stands still, as in the background.
      (ms) => {
        if (now >= 10_000) return new Promise(() => {});
        now += ms;
        return Promise.resolve();
      },
      () => now,
    );
    const owner = { onSent: vi.fn(), onBack: vi.fn() };
    store.hold(ANSWER, MAIL, owner, null);
    await vi.waitFor(() => expect(store.get("o1")?.phase).toBe("leaving"));
    expect(asks).toBe(0);
    for (const n of [1, 2, 3]) {
      store.wake();
      await vi.waitFor(() => expect(asks).toBe(n));
      await new Promise((done) => setTimeout(done, 0));
    }
    expect(owner.onSent).toHaveBeenCalledWith(MAIL);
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
