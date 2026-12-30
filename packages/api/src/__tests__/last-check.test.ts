/** The remembered provider check (mail/last-check.ts) behind Today's customer replies. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runningWork } from "../handover/running-work.js";

const role = vi.hoisted(() => ({ live: true }));
vi.mock("../handover/role.js", () => ({ mayStartBackgroundWork: () => role.live }));

import { type AskOptions, LastChecks } from "../mail/last-check.js";

const FRESH = 30_000;
const DAY = 86_400_000;
const START = new Date("2026-12-30T12:00:00Z");

function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

let checks: LastChecks<string>;
const onError = vi.fn();
const ask = (check: AskOptions<string>["check"], more: Partial<AskOptions<string>> = {}) =>
  checks.ask("u1 a", { question: "q", check, onError, ...more });
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  role.live = true;
  onError.mockReset();
  checks = new LastChecks({ name: "test-check", freshMs: FRESH, maxAgeMs: DAY, maxEntries: 3 });
});
afterEach(() => vi.useRealTimers());

describe("the last check", () => {
  it("waits the first time, then answers without asking while it is fresh", async () => {
    const check = vi.fn(async () => "open");
    expect(await ask(check)).toBe("open");
    vi.advanceTimersByTime(FRESH - 1);
    expect(await ask(check)).toBe("open");
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(false);
  });

  it("answers at once when it is older, and has the new answer one ask later", async () => {
    await ask(async () => "open");
    vi.advanceTimersByTime(FRESH);
    const slow = later<string>();
    const check = vi.fn(() => slow.promise);
    const afterBehind = vi.fn(async () => {});
    expect(await ask(check, { afterBehind })).toBe("open");
    // Asked again meanwhile: one check is enough.
    expect(await ask(check, { afterBehind })).toBe("open");
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(true);
    expect(runningWork("background").map(({ name }) => name)).toEqual(["test-check"]);
    slow.resolve("answered");
    await settle();
    expect(afterBehind).toHaveBeenCalledWith("answered");
    expect(runningWork()).toEqual([]);
    expect(await ask(check)).toBe("answered");
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("waits when something happened after the last check began", async () => {
    await ask(async () => "open");
    vi.advanceTimersByTime(1_000);
    expect(await ask(async () => "answered", { notBefore: Date.now() })).toBe("answered");
  });

  it("does not join a running check that began before that", async () => {
    const old = later<string>();
    const first = ask(() => old.promise);
    vi.advanceTimersByTime(1_000);
    expect(await ask(async () => "answered", { notBefore: Date.now() })).toBe("answered");
    old.resolve("open");
    expect(await first).toBe("open");
    // The older check ended last and does not win.
    expect(await ask(async () => "unused")).toBe("answered");
  });

  it("waits for another question, for an answer that is none, and after a day", async () => {
    await ask(async () => "open");
    expect(await ask(async () => "other", { question: "q2" })).toBe("other");
    expect(await ask(async () => "failed", { question: "q3" })).toBe("failed");
    const usable = (answer: string) => answer !== "failed";
    expect(await ask(async () => "open", { question: "q3", usable })).toBe("open");
    vi.advanceTimersByTime(DAY);
    expect(await ask(async () => "next day", { question: "q3", usable })).toBe("next day");
  });

  it("two people waiting for the same check share it", async () => {
    const slow = later<string>();
    const check = vi.fn(() => slow.promise);
    const both = Promise.all([ask(check), ask(check)]);
    slow.resolve("open");
    expect(await both).toEqual(["open", "open"]);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("starts nothing behind an answer in a process that may not", async () => {
    await ask(async () => "open");
    vi.advanceTimersByTime(FRESH);
    role.live = false;
    const check = vi.fn(async () => "answered");
    expect(await ask(check)).toBe("answered");
    expect(check).toHaveBeenCalledWith(false);
  });

  it("reports a failed check behind an answer and keeps the last answer", async () => {
    await ask(async () => "open");
    vi.advanceTimersByTime(FRESH);
    const boom = new Error("boom");
    expect(await ask(() => Promise.reject(boom))).toBe("open");
    await settle();
    expect(onError).toHaveBeenCalledWith(boom);
    vi.advanceTimersByTime(FRESH);
    expect(await ask(async () => "answered")).toBe("open");
    await settle();
    expect(await ask(async () => "unused")).toBe("answered");
  });

  it("forgets one user's answers, and what a running check brings", async () => {
    await ask(async () => "open");
    await checks.ask("u2 a", { question: "q", check: async () => "theirs", onError });
    const slow = later<string>();
    const running = checks.ask("u1 b", { question: "q", check: () => slow.promise, onError });
    checks.forget("u1 ");
    slow.resolve("late");
    await running;
    const again = vi.fn(async () => "again");
    expect(await ask(again)).toBe("again");
    expect(await checks.ask("u1 b", { question: "q", check: again, onError })).toBe("again");
    expect(await checks.ask("u2 a", { question: "q", check: again, onError })).toBe("theirs");
  });

  it("holds no more than its limit, dropping what was used longest ago", async () => {
    const put = (key: string, check = vi.fn(async () => key)) =>
      checks.ask(key, { question: "q", check, onError });
    for (const key of ["a", "b", "c"]) await put(key);
    await put("a");
    await put("d");
    const again = vi.fn(async () => "again");
    expect(await put("a", again)).toBe("a");
    expect(await put("b", again)).toBe("again");
  });
});
