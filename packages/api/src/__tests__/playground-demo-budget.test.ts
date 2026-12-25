/** The free playground's daily spending, kept across restarts. The database is one row in memory. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  rows: new Map<string, number>(),
  down: false,
  hang: false,
}));
const queryRaw = vi.hoisted(() => vi.fn());
const logDbFailure = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: { $queryRaw: queryRaw } }));
vi.mock("../report-db-failure.js", () => ({ logDbFailure }));

import {
  _resetDemoBudget,
  flushDemoBudget,
  loadDemoBudget,
  returnDemoBudget,
  takeDemoBudget,
} from "../routes/playground-demo-budget.js";

const NOON = new Date("2026-12-24T12:00:00Z");
const ROW = "playground_day:2026-12-24";
const cents = (n: number) => n * 1_000_000;
/** A new process: nothing in memory, the row as it was. */
const restart = () => _resetDemoBudget();

beforeEach(() => {
  vi.useFakeTimers({ now: NOON, toFake: ["Date", "setTimeout", "clearTimeout"] });
  db.rows.clear();
  db.down = false;
  db.hang = false;
  logDbFailure.mockReset();
  queryRaw.mockReset().mockImplementation(async (sql: TemplateStringsArray, ...v: unknown[]) => {
    if (db.hang) await new Promise(() => {});
    if (db.down) throw new Error("down");
    if (sql.join("").includes("SELECT") && !sql.join("").includes("INSERT")) {
      const spent = db.rows.get(String(v[1]));
      return spent === undefined ? [] : [{ spent: BigInt(spent) }];
    }
    const id = String(v[0]);
    db.rows.set(id, (db.rows.get(id) ?? 0) + Number(v[3]));
    return [{ spent: BigInt(db.rows.get(id) ?? 0) }];
  });
  restart();
});
afterEach(() => {
  restart();
  vi.useRealTimers();
});

describe("the free playground's daily budget", () => {
  it("is not given again by a restart", async () => {
    await loadDemoBudget();
    expect(takeDemoBudget(30, 50)).toBe("2026-12-24");
    await flushDemoBudget();
    restart();
    await loadDemoBudget();
    expect(takeDemoBudget(30, 50)).toBeNull();
    expect(takeDemoBudget(20, 50)).toBe("2026-12-24");
  });

  it("writes what a sort really cost, once a minute", async () => {
    await loadDemoBudget();
    const day = takeDemoBudget(0.85, 50);
    returnDemoBudget(String(day), 0.82);
    expect(db.rows.size).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(db.rows.get(ROW)).toBeCloseTo(cents(0.03), -1);
  });

  it("counts what another instance spent, from the answer to its own write", async () => {
    await loadDemoBudget();
    takeDemoBudget(10, 50);
    db.rows.set(ROW, cents(35));
    await flushDemoBudget();
    expect(takeDemoBudget(10, 50)).toBeNull();
    expect(takeDemoBudget(5, 50)).not.toBeNull();
  });

  it("starts again on a new UTC day, and still writes yesterday's rest", async () => {
    await loadDemoBudget();
    takeDemoBudget(50, 50);
    vi.setSystemTime(new Date("2026-12-25T00:00:10Z"));
    await loadDemoBudget();
    expect(takeDemoBudget(50, 50)).toBe("2026-12-25");
    await flushDemoBudget();
    expect(db.rows.get(ROW)).toBe(cents(50));
    expect(db.rows.get("playground_day:2026-12-25")).toBe(cents(50));
  });

  it("does not know the total while the database cannot be read, and asks again", async () => {
    db.rows.set(ROW, cents(45));
    db.down = true;
    expect(await loadDemoBudget()).toBe(false);
    expect(logDbFailure).toHaveBeenCalledOnce();
    db.down = false;
    expect(await loadDemoBudget()).toBe(true);
    expect(takeDemoBudget(10, 50)).toBeNull();
    expect(takeDemoBudget(5, 50)).not.toBeNull();
  });

  it("keeps an amount whose write failed, and writes it with the next one", async () => {
    await loadDemoBudget();
    takeDemoBudget(10, 50);
    db.down = true;
    await flushDemoBudget();
    db.down = false;
    expect(takeDemoBudget(45, 50)).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(db.rows.get(ROW)).toBe(cents(10));
  });

  it("does not keep a visitor waiting for a database that hangs", async () => {
    db.hang = true;
    const known = loadDemoBudget();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await known).toBe(false);
  });

  it("reads once per start and day", async () => {
    await Promise.all([loadDemoBudget(), loadDemoBudget()]);
    await loadDemoBudget();
    expect(queryRaw).toHaveBeenCalledOnce();
  });

  it("never writes an amount twice, and counts it as spent while it is on its way", async () => {
    await loadDemoBudget();
    takeDemoBudget(30, 50);
    const writes = Promise.all([flushDemoBudget(), flushDemoBudget()]);
    expect(takeDemoBudget(30, 50)).toBeNull();
    await writes;
    expect(db.rows.get(ROW)).toBe(cents(30));
  });
});
