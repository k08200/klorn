import { describe, expect, it } from "vitest";
import { dropIdle, keep, keptBytes, keptRow, touch } from "../kept-rows-memory.js";

const row = (chars: number) => ({ text: "x".repeat(chars) });

describe("the memory of kept rows", () => {
  it("stays inside its budget; the least recently used rows leave first", () => {
    for (let i = 0; i < 80; i += 1) {
      keep(`row ${i}`, "1", row(200_000), i);
      const first = keptRow("row 0");
      if (first) touch("row 0", first, i);
    }
    expect(keptBytes()).toBeLessThanOrEqual(24_000_000);
    expect(keptBytes()).toBeGreaterThan(20_000_000);
    expect(keptRow("row 0")).toBeDefined();
    expect(keptRow("row 1")).toBeUndefined();
    expect(keptRow("row 79")).toBeDefined();
  });

  it("does not keep a very large row", () => {
    keep("large", "1", row(100), 0);
    keep("large", "2", row(300_000), 0);
    expect(keptRow("large")).toBeUndefined();
    expect(keptBytes()).toBe(0);
  });

  it("drops what nobody asked for in an hour", () => {
    keep("old", "1", row(10), 0);
    keep("used", "1", row(10), 30 * 60_000);
    dropIdle(61 * 60_000);
    expect(keptRow("old")).toBeUndefined();
    expect(keptRow("used")).toBeDefined();
  });
});
