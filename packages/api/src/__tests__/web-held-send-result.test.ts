import { describe, expect, it, vi } from "vitest";
import {
  heldSendResult,
  RESULT_WAITS_MS,
} from "../../../web/src/components/mail/held-send-result.js";
import {
  clearHeldSend,
  holdSend,
  markOwed,
  sendUnsettled,
  updateHeldSend,
} from "../../../web/src/components/mail/held-send-store.js";

const LEFT = "2026-12-31T00:00:10.000Z";
const now = async () => {};
const reads = (...answers: Array<[string, string?] | Error>) => {
  const read = vi.fn(async () => {
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return { status: next?.[0], errorCode: next?.[1] ?? null } as never;
  });
  return read;
};

describe("what a held send's toast says once the countdown ends", () => {
  it.each([
    ["sent", reads(["HELD"], ["SENDING"], ["SENT"]), "sent"],
    ["refused by the provider", reads(["SENDING"], ["FAILED", "REFUSED"]), "failed"],
    ["nobody knows", reads(["FAILED", "OUTCOME_UNKNOWN"]), "unknown"],
    ["cancelled elsewhere", reads(["CANCELLED"]), null],
    ["signed out meanwhile", reads(new Error("API 401: {}")), null],
    ["the row is gone", reads(new Error("API 404: {}")), "unknown"],
    ["a blip, then sent", reads(new Error("network down"), ["SENT"]), "sent"],
  ])("%s", async (_name, read, expected) => {
    expect(await heldSendResult(read, LEFT, now)).toBe(expected);
  });

  it("says nothing yet while a mail with files waits for its turn", async () => {
    const waited: string[] = Array.from({ length: 25 }, () => "HELD");
    const read = reads(...waited.map((s): [string] => [s]), ["SENDING"], ["SENT"]);
    expect(await heldSendResult(read, LEFT, now)).toBe("sent");
    const inAll = RESULT_WAITS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(inAll).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it("never says sent when no answer comes, and stops asking", async () => {
    const read = reads(["SENDING"]);
    expect(await heldSendResult(read, LEFT, now)).toBe("unknown");
    expect(read).toHaveBeenCalledTimes(RESULT_WAITS_MS.length);
  });

  describe("over a restart", () => {
    const AGAIN = "2026-12-31T00:00:55.000Z";
    const clock = () => Date.parse("2026-12-31T00:00:45.000Z");
    const held = (sendAt: string) => ({ status: "HELD", errorCode: null, sendAt }) as never;

    it("a new undo time is offered again, and read soon after the start", async () => {
      const waits: number[] = [];
      let n = 0;
      const read = async () => {
        n += 1;
        // Its old time first, then away for half a minute, then held anew.
        if (n < 8) return held(LEFT);
        if (n < 18) throw new Error("API 503: {}");
        return held(AGAIN);
      };
      const wait = async (ms: number) => void waits.push(ms);
      expect(await heldSendResult(read, LEFT, wait, clock)).toEqual({ heldUntil: AGAIN });
      expect(waits.slice(8)).toEqual(Array.from({ length: 10 }, () => 3000));
    });

    it("the old time, or one that is over, is not offered", async () => {
      const over = "2026-12-31T00:00:40.000Z";
      let n = 0;
      const read = async () => {
        n += 1;
        return n === 3
          ? ({ status: "SENT", errorCode: null } as never)
          : held(n === 1 ? LEFT : over);
      };
      expect(await heldSendResult(read, LEFT, now, clock)).toBe("sent");
    });

    it("a server that never comes back is asked every 3 s for 3 minutes, then rarely, then no more", async () => {
      const waits: number[] = [];
      const read = async () => {
        throw new Error("network down");
      };
      const wait = async (ms: number) => void waits.push(ms);
      expect(await heldSendResult(read, LEFT, wait, clock)).toBe("unknown");
      expect(waits.filter((ms) => ms === 3000).length).toBeGreaterThanOrEqual(60);
      expect(waits).toHaveLength(60 + RESULT_WAITS_MS.length);
    });
  });
});

describe("a send that still needs this page", () => {
  const response = { outboxId: "h-9", sendAt: LEFT, delaySeconds: 10, held: true } as never;
  const later = Date.parse(LEFT) + 1;

  it("also when its time is over: while an Undo waits, and until its end is known", () => {
    holdSend(response, { subject: null });
    expect(sendUnsettled(later - 2)).toBe(true);
    expect(sendUnsettled(later)).toBe(false);
    updateHeldSend("h-9", { undo: "waiting" });
    expect(sendUnsettled(later)).toBe(true);
    clearHeldSend("h-9");
    expect(sendUnsettled(later)).toBe(false);
    markOwed("h-9", true);
    expect(sendUnsettled(later)).toBe(true);
    markOwed("h-9", false);
    expect(sendUnsettled(later)).toBe(false);
  });
});
