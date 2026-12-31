import { describe, expect, it } from "vitest";
import {
  FREE_OWN_SEND_RECIPIENTS,
  type HeldState,
  roomFor,
  type SendSlot,
} from "../mail/free-send-count.js";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
let n = 0;
const slot = (recipients: number, hours: number, heldSendId: string | null = null): SendSlot => ({
  id: `slot-${++n}`,
  recipients,
  heldSendId,
  createdAt: ago(hours),
});
const held = (status: string, more: Partial<HeldState> = {}) =>
  new Map([["h", { status, errorCode: null, completedAt: null, ...more }]]);
const NONE = new Map<string, HeldState>();

describe("the daily limit on a Free user's own mail", () => {
  it("is 50 people, counted per person and not per mail", () => {
    expect(FREE_OWN_SEND_RECIPIENTS).toBe(50);
    expect(roomFor(20, [slot(20, 1), slot(10, 2)], NONE, NOW)).toEqual({ fits: true });
    expect(roomFor(21, [slot(20, 1), slot(10, 2)], NONE, NOW).fits).toBe(false);
  });

  it("opens when enough of the oldest mails are 24 hours old", () => {
    const slots = [slot(20, 1), slot(10, 5), slot(20, 20)];
    expect(roomFor(20, slots, NONE, NOW)).toEqual({
      fits: false,
      opensAt: new Date(NOW.getTime() + 4 * HOUR),
    });
    expect(roomFor(21, slots, NONE, NOW)).toEqual({
      fits: false,
      opensAt: new Date(NOW.getTime() + 19 * HOUR),
    });
  });

  it("counts a mail until it is exactly 24 hours old", () => {
    expect(roomFor(1, [slot(50, 24)], NONE, NOW)).toEqual({ fits: true });
    expect(roomFor(1, [slot(50, 23.99)], NONE, NOW).fits).toBe(false);
  });

  it.each([
    ["CANCELLED", null],
    ["FAILED", "REFUSED"],
    ["FAILED", "UNSUPPORTED"],
    ["FAILED", "RECEIPT_UNAVAILABLE"],
    ["FAILED", "INBOX_UNLINKED"],
    ["FAILED", "EMAIL_NOT_FOUND"],
  ])("does not count a held mail that did not go (%s %s)", (status, errorCode) => {
    expect(roomFor(50, [slot(50, 1, "h")], held(status, { errorCode }), NOW).fits).toBe(true);
  });

  it.each([
    ["HELD", null],
    ["SENDING", null],
    ["SENT", null],
    ["FAILED", "OUTCOME_UNKNOWN"],
    ["FAILED", "SEND_FAILED"],
    ["FAILED", null],
  ])("counts a held mail that went or may have gone (%s %s)", (status, errorCode) => {
    expect(roomFor(1, [slot(50, 1, "h")], held(status, { errorCode }), NOW).fits).toBe(false);
  });

  it("counts a held mail from when it left, and one still waiting whatever its age", () => {
    const late = held("SENT", { completedAt: ago(2) });
    expect(roomFor(1, [slot(50, 30, "h")], late, NOW)).toEqual({
      fits: false,
      opensAt: new Date(NOW.getTime() + 22 * HOUR),
    });
    expect(roomFor(1, [slot(50, 30, "h")], held("HELD"), NOW).fits).toBe(false);
  });

  it("counts two tries of one request once", () => {
    const slots = [slot(20, 1, "h"), slot(20, 1, "h")];
    expect(roomFor(30, slots, held("HELD"), NOW).fits).toBe(true);
    expect(roomFor(31, slots, held("HELD"), NOW).fits).toBe(false);
  });

  it("counts a slot whose held row is gone or never came", () => {
    expect(roomFor(1, [slot(50, 1, "h")], NONE, NOW).fits).toBe(false);
  });
});
