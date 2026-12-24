import { describe, expect, it } from "vitest";
import { mockPendingActions, nextFriday } from "./fixtures";

describe("the approval that moves a meeting to Friday 15:00", () => {
  it("is on a Friday, after today, whatever day it is", () => {
    // 2026-10-16 (the fixture clock) is itself a Friday.
    expect(nextFriday(Date.parse("2026-10-16T10:28:00+09:00"), 15)).toBe(
      "2026-10-23T06:00:00.000Z",
    );
    expect(nextFriday(Date.parse("2026-10-15T23:59:00+09:00"), 15)).toBe(
      "2026-10-16T06:00:00.000Z",
    );
    expect(nextFriday(Date.parse("2026-10-17T00:00:00+09:00"), 15)).toBe(
      "2026-10-23T06:00:00.000Z",
    );
  });

  it("carries the date its title names", () => {
    const now = Date.parse("2026-10-16T10:28:00+09:00");
    const move = mockPendingActions(now).find((a) => a.id === "pa-move");
    expect(move?.targetLabel).toContain("금 15:00");
    expect(JSON.stringify(move?.toolArgs)).toContain("2026-10-23T06:00:00.000Z");
  });
});
