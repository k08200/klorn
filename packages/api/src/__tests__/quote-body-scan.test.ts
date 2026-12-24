import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { emailMessage: { findMany: mocks.findMany } } }));

import {
  MAX_QUOTE_BODY_IDS,
  quoteBodyMailIds,
  resetQuoteBodyScans,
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
});
