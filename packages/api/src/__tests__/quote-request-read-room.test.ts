import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A model read of quote requests never takes a call, or the money for one, from
 * mail sorting: with the judge reserve off and on.
 */

const mocks = vi.hoisted(() => ({ cents: 0, reserve: 0, globalMicroCents: 0, cap: 100 }));
vi.mock("../db.js", () => ({
  prisma: {
    llmCostLedger: { findUnique: async () => ({ cents: mocks.cents }) },
    globalCostLedger: { findUnique: async () => ({ microCents: mocks.globalMicroCents }) },
  },
}));
vi.mock("../config.js", async (original) => ({
  ...(await original<typeof import("../config.js")>()),
  PAYWALL_ENABLED: false,
  GLOBAL_DAILY_COST_CAP_CENTS: 5_000,
  LLM_USER_BACKGROUND_DAILY_CAP: 200,
  LLM_USER_RPM: 100_000,
  get DAILY_COST_CAP_CENTS() {
    return mocks.cap;
  },
  get JUDGE_BUDGET_RESERVE_CENTS() {
    return mocks.reserve;
  },
}));

import { estimatePrebillCents } from "../billing/llm-usage.js";
import {
  _resetAllUserWindowsForTests,
  awaitUserCallSlot,
  checkAndRecordUserCall,
  getUserUsage,
  judgeCallsLeft,
} from "../billing/quota-limiter.js";
import { JUDGE_MODEL } from "../llm/openai.js";
import { MAX_READS_PER_DAY } from "../mail/quote-request-model-queue.js";
import { modelReadModel } from "../mail/quote-request-model-read.js";
import { moneyForRead } from "../mail/quote-request-read-room.js";

const USER = "user";
const READ = { priority: "background", ownDailyLimit: true, maxWaitMs: 0 } as const;
const sort = () => checkAndRecordUserCall(USER, { priority: "background", reserved: true });
/** Sorting calls admitted until the daily count refuses one. */
function sortUntilRefused(): number {
  for (let n = 0; ; n++) {
    try {
      sort();
    } catch {
      return n;
    }
  }
}

beforeEach(() => {
  _resetAllUserWindowsForTests();
  Object.assign(mocks, { cents: 0, reserve: 0, globalMicroCents: 0, cap: 100 });
});

describe.each([
  ["off", 0, 200],
  ["on", 25, 400],
])("with the judge reserve %s", (_name, reserve, calls) => {
  beforeEach(() => {
    mocks.reserve = reserve;
  });

  it("leaves sorting every call it has without the reads", async () => {
    expect(sortUntilRefused()).toBe(calls);
    _resetAllUserWindowsForTests();
    for (let i = 0; i < MAX_READS_PER_DAY; i++) await awaitUserCallSlot(USER, READ);
    expect(getUserUsage(USER).backgroundDailyUsed).toBe(0);
    expect(judgeCallsLeft(USER)).toBe(calls);
    expect(sortUntilRefused()).toBe(calls);
    // And a read still goes when sorting has used its whole count.
    await expect(awaitUserCallSlot(USER, READ)).resolves.toBeUndefined();
    expect(judgeCallsLeft(USER)).toBe(0);
  });

  it("leaves the money for every sorting call still to come", async () => {
    const sortingCents = calls * estimatePrebillCents(JUDGE_MODEL);
    const ordinary = mocks.cap - reserve;
    mocks.cents = Math.floor(ordinary - sortingCents - estimatePrebillCents(modelReadModel()));
    expect(await moneyForRead(USER, {})).toBe(true);
    mocks.cents += 1;
    expect(await moneyForRead(USER, {})).toBe(false);
    // Once sorting has made its calls, the rest is free for reads.
    sortUntilRefused();
    expect(await moneyForRead(USER, {})).toBe(true);
    mocks.cents = ordinary;
    expect(await moneyForRead(USER, {})).toBe(false);
  });
});

it("still counts a read in the per-minute window", async () => {
  await awaitUserCallSlot(USER, READ);
  expect(getUserUsage(USER).rpmUsed).toBe(1);
});

it("keeps the free tier's cap for sorting", async () => {
  mocks.cap = 10;
  expect(await moneyForRead(USER, {})).toBe(false);
  // The user's own key pays for both, as long as it serves.
  expect(await moneyForRead(USER, { anthropicApiKey: "own" })).toBe(true);
  mocks.cents = 1;
  expect(await moneyForRead(USER, { anthropicApiKey: "own" })).toBe(false);
});

it("leaves the last tenth of the global ceiling alone", async () => {
  mocks.globalMicroCents = 4_400 * 10_000;
  expect(await moneyForRead(USER, {})).toBe(true);
  mocks.globalMicroCents = 4_600 * 10_000;
  expect(await moneyForRead(USER, {})).toBe(false);
});

it("says once a day that a dear escalation model holds the reads back", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const notices = () => warn.mock.calls.filter(([line]) => String(line).includes("ESCALATION"));
  mocks.cap = 11;
  expect(await moneyForRead(USER, {})).toBe(true);
  expect(notices()).toHaveLength(0);
  vi.stubEnv("JUDGE_ESCALATION_MODEL", "claude-opus-5-6");
  expect(await moneyForRead(USER, {})).toBe(false);
  expect(await moneyForRead(USER, {})).toBe(false);
  expect(notices()).toHaveLength(1);
  expect(JSON.stringify(notices())).not.toContain(USER);
  vi.unstubAllEnvs();
  warn.mockRestore();
});
