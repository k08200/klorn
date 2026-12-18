import { describe, expect, it } from "vitest";
import type { CalendarEventWire } from "../../api/wire";
import { mayTakeAnswer } from "./RsvpBar";

const base: CalendarEventWire = {
  id: "e",
  title: "t",
  startTime: "2026-12-20T01:00:00.000Z",
  endTime: "2026-12-20T02:00:00.000Z",
  location: null,
  allDay: false,
  provider: "GOOGLE",
  sourceAccountId: null,
};

describe("mayTakeAnswer", () => {
  it("asks only for an upcoming primary Google event", () => {
    expect(mayTakeAnswer(base, false)).toBe(true);
    expect(mayTakeAnswer(base, true)).toBe(false);
    expect(mayTakeAnswer({ ...base, sourceAccountId: "cal-work", readOnly: true }, false)).toBe(
      false,
    );
    expect(mayTakeAnswer({ ...base, provider: "ICLOUD" }, false)).toBe(false);
    expect(mayTakeAnswer({ ...base, provider: "LOCAL" }, false)).toBe(false);
  });
});
