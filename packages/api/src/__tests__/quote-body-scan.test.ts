import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), capture: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { emailMessage: { findMany: mocks.findMany } } }));
vi.mock("../report-db-failure.js", () => ({ captureDbFailure: mocks.capture }));

import {
  MAX_QUOTE_BODY_IDS,
  MAX_QUOTE_BODY_USERS,
  quoteBodyMailIds,
  resetQuoteBodyScans,
  SCAN_TIMEOUT_MS,
  TIMEOUT_PAUSE_MS,
} from "../mail/quote-body-scan.js";

const START = new Date("2026-12-24T00:00:00.000Z");
const SINCE = new Date("2026-09-25T00:00:00.000Z");
const MINUTE = 60_000;
const later = (minutes: number) => vi.setSystemTime(START.getTime() + minutes * MINUTE);
const ids = (...list: string[]) => list.map((id) => ({ id }));
const where = (call: number) => mocks.findMany.mock.calls[call]?.[0].where;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  mocks.findMany.mockReset();
  mocks.capture.mockReset();
  resetQuoteBodyScans();
  return () => vi.useRealTimers();
});

describe("remembering which mail bodies name a quote", () => {
  it("reads every body once, then only rows written since", async () => {
    mocks.findMany.mockResolvedValueOnce(ids("a")).mockResolvedValueOnce(ids("b"));
    expect(await quoteBodyMailIds("user", SINCE)).toEqual(["a"]);
    expect(where(0)).toMatchObject({ userId: "user", receivedAt: { gte: SINCE } });
    expect(where(0)).not.toHaveProperty("updatedAt");

    later(30);
    expect(await quoteBodyMailIds("user", SINCE)).toEqual(["a", "b"]);
    // Ten minutes before the first scan started.
    expect(where(1).updatedAt).toEqual({ gte: new Date(START.getTime() - 10 * MINUTE) });
  });

  it("starts over when the Chinese terms are switched on or off", async () => {
    mocks.findMany.mockResolvedValueOnce(ids("a")).mockResolvedValueOnce(ids("a", "zh"));
    expect(await quoteBodyMailIds("user", SINCE)).toEqual(["a"]);
    expect(await quoteBodyMailIds("user", SINCE, [], true)).toEqual(["a", "zh"]);
    expect(where(1)).not.toHaveProperty("updatedAt");
    expect(JSON.stringify(where(0))).not.toContain("报价");
    expect(JSON.stringify(where(1))).toContain("报价");
  });

  it("counts from the start of the last scan, not its end", async () => {
    mocks.findMany.mockImplementationOnce(async () => {
      later(20);
      return [];
    });
    mocks.findMany.mockResolvedValueOnce([]);
    await quoteBodyMailIds("user", SINCE);
    await quoteBodyMailIds("user", SINCE);
    expect(where(1).updatedAt).toEqual({ gte: new Date(START.getTime() - 10 * MINUTE) });
  });

  it("starts over after a day and drops ids that are gone", async () => {
    mocks.findMany.mockResolvedValueOnce(ids("old")).mockResolvedValueOnce(ids("new"));
    await quoteBodyMailIds("user", SINCE);
    later(24 * 60);
    expect(await quoteBodyMailIds("user", SINCE)).toEqual(["new"]);
    expect(where(1)).not.toHaveProperty("updatedAt");
  });

  it("keeps users apart", async () => {
    mocks.findMany.mockResolvedValueOnce(ids("a")).mockResolvedValueOnce(ids("b"));
    expect(await quoteBodyMailIds("one", SINCE)).toEqual(["a"]);
    expect(await quoteBodyMailIds("two", SINCE)).toEqual(["b"]);
    expect(where(1)).toMatchObject({ userId: "two" });
    expect(where(1)).not.toHaveProperty("updatedAt");
  });

  it("two calls at once read every body once", async () => {
    mocks.findMany.mockResolvedValueOnce(ids("a")).mockResolvedValueOnce([]);
    const both = await Promise.all([
      quoteBodyMailIds("user", SINCE),
      quoteBodyMailIds("user", SINCE),
    ]);
    expect(both).toEqual([["a"], ["a"]]);
    expect(where(1)).toHaveProperty("updatedAt");
  });

  it("reports a failed scan and reads everything on the next call", async () => {
    mocks.findMany.mockResolvedValueOnce(ids("a"));
    await quoteBodyMailIds("user", SINCE);
    mocks.findMany.mockRejectedValueOnce(new Error("db down")).mockResolvedValueOnce(ids("a", "b"));
    await expect(quoteBodyMailIds("user", SINCE)).rejects.toThrow("db down");
    expect(await quoteBodyMailIds("user", SINCE)).toEqual(["a", "b"]);
    expect(where(2)).not.toHaveProperty("updatedAt");
  });

  it("says so when there are too many to list, without scanning again", async () => {
    const many = Array.from({ length: MAX_QUOTE_BODY_IDS + 1 }, (_, i) => ({ id: `m${i}` }));
    mocks.findMany.mockResolvedValueOnce(many);
    expect(await quoteBodyMailIds("user", SINCE)).toBeNull();
    expect(await quoteBodyMailIds("user", SINCE)).toBeNull();
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
  });

  it("holds the cap when later scans add up past it, until the daily rebuild", async () => {
    const full = Array.from({ length: MAX_QUOTE_BODY_IDS }, (_, i) => ({ id: `m${i}` }));
    mocks.findMany.mockResolvedValueOnce(full).mockResolvedValueOnce(ids("m0"));
    expect(await quoteBodyMailIds("user", SINCE)).toHaveLength(MAX_QUOTE_BODY_IDS);
    expect(await quoteBodyMailIds("user", SINCE)).toHaveLength(MAX_QUOTE_BODY_IDS);
    mocks.findMany.mockResolvedValueOnce(ids("one-more")).mockResolvedValueOnce(ids("a"));
    expect(await quoteBodyMailIds("user", SINCE)).toBeNull();
    expect(await quoteBodyMailIds("user", SINCE)).toBeNull();
    expect(mocks.findMany).toHaveBeenCalledTimes(3);
    later(24 * 60);
    expect(await quoteBodyMailIds("user", SINCE)).toEqual(["a"]);
    expect(where(3)).not.toHaveProperty("updatedAt");
  });

  it("forgets the user who asked longest ago past the user cap", async () => {
    mocks.findMany.mockResolvedValue([]);
    for (let i = 0; i < MAX_QUOTE_BODY_USERS; i++) await quoteBodyMailIds(`u${i}`, SINCE);
    await quoteBodyMailIds("u0", SINCE);
    await quoteBodyMailIds("new", SINCE);
    mocks.findMany.mockClear();
    await quoteBodyMailIds("u0", SINCE);
    await quoteBodyMailIds("u1", SINCE);
    expect(where(0)).toHaveProperty("updatedAt");
    expect(where(1)).not.toHaveProperty("updatedAt");
  });

  it("a hung scan falls back to the body patterns and does not hold up later calls", async () => {
    let finish: (rows: Array<{ id: string }>) => void = () => {};
    mocks.findMany.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const waiting = Promise.all([
      quoteBodyMailIds("user", SINCE),
      quoteBodyMailIds("user", SINCE),
      quoteBodyMailIds("user", SINCE),
    ]);
    // One timeout for all three, not one each.
    await vi.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS);
    expect(await waiting).toEqual([null, null, null]);
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.capture).toHaveBeenCalledTimes(1);

    // Its late answer is not remembered: after the pause every body is read again.
    finish(ids("late"));
    await vi.advanceTimersByTimeAsync(TIMEOUT_PAUSE_MS - 1);
    expect(await quoteBodyMailIds("user", SINCE)).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    mocks.findMany.mockResolvedValueOnce(ids("a"));
    expect(await quoteBodyMailIds("user", SINCE)).toEqual(["a"]);
    expect(where(1)).not.toHaveProperty("updatedAt");
  });
});
