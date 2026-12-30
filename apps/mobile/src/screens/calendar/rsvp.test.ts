import { describe, expect, it } from "vitest";
import type { CalendarEventWire } from "../../api/wire";
import { onPrimaryGoogle } from "./RsvpBar";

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

describe("onPrimaryGoogle", () => {
  it("is true only for an event of the primary Google calendar", () => {
    expect(onPrimaryGoogle(base)).toBe(true);
    expect(onPrimaryGoogle({ ...base, sourceAccountId: "cal-work", readOnly: true })).toBe(false);
    expect(onPrimaryGoogle({ ...base, provider: "ICLOUD" })).toBe(false);
    expect(onPrimaryGoogle({ ...base, provider: "LOCAL" })).toBe(false);
  });
});
