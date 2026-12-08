// GET /api/billing/status `aiAllowance` end to end through the real cost gate
// (billing/cost-guard.ts) and the real entitlement check (billing/stripe.ts):
// only the database is faked. routes-billing.test.ts covers the route with the
// reader mocked; this covers the two together, with the paywall on and off.
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../mail/email.js", () => ({
  sendVerificationEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthUrl: vi.fn(),
  getLoginAuthUrl: vi.fn(),
  getAuthedClient: vi.fn(),
  getGoogleUserInfo: vi.fn(),
  getOAuth2Client: vi.fn(),
  GMAIL_TOOLS: [],
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../billing/cost-trip-alert.js", () => ({ notifyCostCapTrip: vi.fn() }));

const state = vi.hoisted(() => ({
  plan: "FREE",
  role: "USER",
  ledgerCents: null as number | null,
}));

vi.mock("../db.js", () => {
  const user = () => ({
    id: "user-1",
    email: "t@e.com",
    plan: state.plan,
    role: state.role,
    stripeId: null,
    paddleCustomerId: null,
    paddleSubscriptionId: null,
    subscriptionStatus: null,
    subscriptionRenewsAt: null,
    subscriptionCancelAt: null,
    sessionsInvalidatedAt: null,
  });
  const prisma = {
    user: { findUnique: vi.fn(async () => user()), update: vi.fn(async () => ({})) },
    message: { count: vi.fn(async () => 0) },
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
    llmCostLedger: {
      findUnique: vi.fn(async () =>
        state.ledgerCents === null ? null : { cents: state.ledgerCents },
      ),
    },
  };
  const db = {
    ...prisma,
    tokenUsage: { aggregate: vi.fn(async () => ({ _sum: { totalTokens: 0, estimatedCost: 0 } })) },
  };
  return { prisma, db };
});

const ENV = ["PAYWALL_ENABLED", "FREE_DAILY_COST_CAP_CENTS", "JUDGE_BUDGET_RESERVE_CENTS"] as const;
const ORIGINAL: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV) ORIGINAL[k] = process.env[k];
  vi.resetModules();
  process.env.FREE_DAILY_COST_CAP_CENTS = "10";
  delete process.env.JUDGE_BUDGET_RESERVE_CENTS;
});

afterEach(() => {
  for (const k of ENV) {
    if (ORIGINAL[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL[k];
  }
  state.plan = "FREE";
  state.role = "USER";
  state.ledgerCents = null;
});

async function status() {
  const { signToken } = await import("../auth.js");
  const { billingRoutes } = await import("../routes/billing.js");
  const app = Fastify();
  await app.register(billingRoutes, { prefix: "/api/billing" });
  const token = signToken({ userId: "user-1", email: "t@e.com" });
  const res = await app.inject({
    method: "GET",
    url: "/api/billing/status",
    headers: { authorization: `Bearer ${token}` },
  });
  await app.close();
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe("GET /api/billing/status aiAllowance (real cost gate)", () => {
  it("reports a Free user's used-up allowance with the paywall on", async () => {
    process.env.PAYWALL_ENABLED = "true";
    state.ledgerCents = 12;
    const body = await status();
    expect(body.aiAllowance).toMatchObject({ usedCents: 12, limitCents: 10, exhausted: true });
    expect(Date.parse(body.aiAllowance.resetsAt)).toBeGreaterThan(Date.now());
  });

  it("reports allowance left for a Free user who has not used it", async () => {
    process.env.PAYWALL_ENABLED = "true";
    state.ledgerCents = 2;
    expect((await status()).aiAllowance).toMatchObject({ usedCents: 2, exhausted: false });
  });

  it("is null for a Pro user with the paywall on", async () => {
    process.env.PAYWALL_ENABLED = "true";
    state.plan = "PRO";
    state.ledgerCents = 99;
    expect((await status()).aiAllowance).toBeNull();
  });

  it("is null for everyone with the paywall off: the payload adds nothing to act on", async () => {
    process.env.PAYWALL_ENABLED = "false";
    state.ledgerCents = 99;
    expect((await status()).aiAllowance).toBeNull();
  });
});
