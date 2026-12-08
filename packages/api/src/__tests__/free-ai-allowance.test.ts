import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A Free user's daily AI allowance, as GET /api/billing/status reports it
 * (paid-launch plan B1). It is read from the same cap the cost gate enforces
 * (billing/cost-guard.ts): the free cap, minus the judge's reserve, against
 * today's LlmCostLedger row. Nothing new is capped; this only says what the
 * gate already decides, so the web can show one honest line once a day.
 */

let mockRow: { cents: number } | null = null;
let mockUser: { plan: string; role: string | null } | null = null;
const ledgerFindUnique = vi.fn(async () => mockRow);

vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => mockUser) },
    llmCostLedger: {
      findUnique: (...args: unknown[]) => ledgerFindUnique(...(args as [])),
      upsert: vi.fn(async () => ({ cents: 0 })),
    },
    globalCostLedger: { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => ({})) },
  },
}));

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
const alerts = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../billing/cost-trip-alert.js", () => ({ notifyCostCapTrip: alerts.notify }));

const ENV = [
  "DAILY_COST_CAP_CENTS",
  "FREE_DAILY_COST_CAP_CENTS",
  "JUDGE_BUDGET_RESERVE_CENTS",
  "PAYWALL_ENABLED",
] as const;
const ORIGINAL: Record<string, string | undefined> = {};

const NOW = new Date("2026-12-08T15:30:00.000Z");

beforeEach(() => {
  for (const k of ENV) ORIGINAL[k] = process.env[k];
  vi.resetModules();
  process.env.DAILY_COST_CAP_CENTS = "100";
  process.env.FREE_DAILY_COST_CAP_CENTS = "10";
  delete process.env.JUDGE_BUDGET_RESERVE_CENTS;
  process.env.PAYWALL_ENABLED = "true";
  mockUser = { plan: "FREE", role: "USER" };
});

afterEach(() => {
  for (const k of ENV) {
    if (ORIGINAL[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL[k];
  }
  mockRow = null;
  mockUser = null;
  ledgerFindUnique.mockClear();
  alerts.notify.mockClear();
  vi.restoreAllMocks();
});

async function allowance() {
  const { readFreeAllowance } = await import("../billing/cost-guard.js");
  return readFreeAllowance("user-1", NOW);
}

describe("readFreeAllowance", () => {
  it("reports a Free user's spend against the free cap, resetting at the next 00:00 UTC", async () => {
    mockRow = { cents: 3 };
    await expect(allowance()).resolves.toEqual({
      usedCents: 3,
      limitCents: 10,
      exhausted: false,
      resetsAt: "2026-12-09T00:00:00.000Z",
    });
  });

  it("reads today's UTC ledger row", async () => {
    mockRow = { cents: 1 };
    await allowance();
    expect(ledgerFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId_dayKey: { userId: "user-1", dayKey: "2026-12-08" } },
      }),
    );
  });

  it("is exhausted exactly when the gate stops ordinary calls", async () => {
    mockRow = { cents: 10 };
    await expect(allowance()).resolves.toMatchObject({ usedCents: 10, exhausted: true });
  });

  it("counts no ledger row as nothing spent", async () => {
    mockRow = null;
    await expect(allowance()).resolves.toMatchObject({ usedCents: 0, exhausted: false });
  });

  // The judge's reserve is where chat, summaries and briefings stop; that is
  // the moment the Free user feels the limit, so it is the limit reported.
  it("uses the ordinary limit when a judge reserve is set", async () => {
    process.env.JUDGE_BUDGET_RESERVE_CENTS = "25";
    mockRow = { cents: 5 };
    // reserve is clamped to half of a 10¢ cap → ordinary calls stop at 5¢.
    await expect(allowance()).resolves.toMatchObject({ limitCents: 5, exhausted: true });
  });

  it("is null for an entitled user: Pro is not shown a Free allowance", async () => {
    mockUser = { plan: "PRO", role: "USER" };
    mockRow = { cents: 99 };
    await expect(allowance()).resolves.toBeNull();
    expect(ledgerFindUnique).not.toHaveBeenCalled();
  });

  it("is null while the paywall is off, before any read", async () => {
    process.env.PAYWALL_ENABLED = "false";
    mockRow = { cents: 99 };
    await expect(allowance()).resolves.toBeNull();
    expect(ledgerFindUnique).not.toHaveBeenCalled();
  });

  it("is null when the free cap is disabled (0)", async () => {
    process.env.FREE_DAILY_COST_CAP_CENTS = "0";
    mockRow = { cents: 99 };
    await expect(allowance()).resolves.toBeNull();
  });

  it("never fires the cost-cap alert: reading is not spending", async () => {
    mockRow = { cents: 50 };
    await allowance();
    expect(alerts.notify).not.toHaveBeenCalled();
  });

  it("lets a ledger read failure reach the caller (the route decides)", async () => {
    ledgerFindUnique.mockRejectedValueOnce(new Error("db down"));
    await expect(allowance()).rejects.toThrow("db down");
  });
});
