import { describe, expect, it } from "vitest";
import { historyTime } from "./ChatHistorySheet";

const now = new Date(2026, 9, 16, 10, 28);

describe("historyTime", () => {
  it("shows the clock today, the day this year, and the year before that", () => {
    expect(historyTime(new Date(2026, 9, 16, 9, 5).toISOString(), now, "en-US")).toMatch(/9:05/);
    expect(historyTime(new Date(2026, 9, 12, 9, 5).toISOString(), now, "en-US")).toBe("Oct 12");
    expect(historyTime(new Date(2025, 9, 12, 9, 5).toISOString(), now, "en-US")).toBe(
      "Oct 12, 2025",
    );
  });

  it("shows nothing for a date it cannot read", () => {
    expect(historyTime("nope", now, "en-US")).toBe("");
  });
});
