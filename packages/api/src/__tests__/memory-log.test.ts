import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryLine, startMemoryLog } from "../ops/memory-log.js";

const MB = 1024 * 1024;

describe("memoryLine", () => {
  it("reports sizes in MB and the uptime in minutes", () => {
    expect(
      memoryLine({ rss: 265.4 * MB, heapUsed: 120 * MB, external: 8.6 * MB }, 301 * 1024, 5_400),
    ).toBe("[memory] rss=265MB peakRss=301MB heapUsed=120MB external=9MB uptime=90min");
  });
});

describe("startMemoryLog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("logs at once and then every ten minutes", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    startMemoryLog();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toMatch(
      /^\[memory\] rss=\d+MB peakRss=\d+MB heapUsed=\d+MB external=\d+MB uptime=\d+min$/,
    );

    vi.advanceTimersByTime(10 * 60 * 1000 - 1);
    expect(log).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(log).toHaveBeenCalledTimes(2);
  });
});
