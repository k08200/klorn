import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
const upsert = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: { sweepPass: { findUnique, upsert } } }));
vi.mock("../report-db-failure.js", () => ({ logDbFailure: vi.fn() }));

import { sweepPasses } from "../sweep-pass.js";

const MINUTE = 60_000;
const T = Date.UTC(2027, 0, 1, 9);

beforeEach(() => {
  vi.clearAllMocks();
  findUnique.mockResolvedValue(null);
  upsert.mockResolvedValue({});
});

describe("sweepPasses", () => {
  it("knows nothing at first, then what was noted; stored at most once an hour", async () => {
    const passes = sweepPasses("s:1");
    expect(await passes.last("u")).toBeUndefined();
    await passes.note("u", { startedAt: T, fullAt: T });
    await passes.note("u", { startedAt: T + 10 * MINUTE, fullAt: T });
    await passes.note("u", { startedAt: T + 59 * MINUTE, fullAt: T });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(await passes.last("u")).toMatchObject({ startedAt: T + 59 * MINUTE, fullAt: T });
    await passes.note("u", { startedAt: T + 60 * MINUTE, fullAt: T });
    expect(upsert).toHaveBeenCalledTimes(2);
    // A pass over everything is stored at once.
    await passes.note("u", { startedAt: T + 61 * MINUTE, fullAt: T + 61 * MINUTE });
    expect(upsert).toHaveBeenCalledTimes(3);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it("after a start reads what was stored, once, each user their own", async () => {
    const passes = sweepPasses("s:1");
    findUnique.mockResolvedValueOnce({ startedAt: new Date(T), fullAt: new Date(T - MINUTE) });
    expect(await passes.last("u")).toMatchObject({ startedAt: T, fullAt: T - MINUTE });
    await passes.last("u");
    expect(await passes.last("other")).toBeUndefined();
    expect(findUnique.mock.calls.map(([args]) => args.where.userId_sweep)).toEqual([
      { userId: "u", sweep: "s:1" },
      { userId: "other", sweep: "s:1" },
    ]);
    // Stored an hour ago: due again.
    await passes.note("u", { startedAt: T + 60 * MINUTE, fullAt: T - MINUTE });
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("a database that fails means a full pass, never an error", async () => {
    const passes = sweepPasses("s:1");
    findUnique.mockRejectedValueOnce(new Error("down"));
    expect(await passes.last("u")).toBeUndefined();
    upsert.mockRejectedValueOnce(new Error("down"));
    await passes.note("u", { startedAt: T, fullAt: T });
    expect(await passes.last("u")).toMatchObject({ startedAt: T });
  });
});
