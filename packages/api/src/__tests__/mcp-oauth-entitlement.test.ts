/**
 * Step A7 PR 3 — who may hold MCP OAuth tokens (mcp-oauth/entitlement.ts). The
 * same rule as POST /api/mcp: with the paywall on, a paid plan, an admin or a
 * Klorn Teams seat. A seat never shows in User.plan, so the effective plan
 * decides, not the stored one. How a seat becomes that plan is mocked here: the
 * effective-tier tests cover it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  paywall: true,
  user: null as { plan: string; role: string | null } | null,
  seatPlan: null as string | null,
}));

vi.mock("../config.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../config.js")>();
  return Object.defineProperty({ ...original }, "PAYWALL_ENABLED", { get: () => state.paywall });
});
vi.mock("../db.js", () => {
  const prisma = { user: { findUnique: vi.fn(async () => state.user) } };
  return { prisma, db: prisma };
});
vi.mock("../org/effective-tier.js", () => ({
  effectivePlan: vi.fn(async (user: { plan: string }) => state.seatPlan ?? user.plan),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { mayUseMcp } = await import("../mcp-oauth/entitlement.js");
const { prisma } = await import("../db.js");
const { effectivePlan } = await import("../org/effective-tier.js");

beforeEach(() => {
  state.paywall = true;
  state.user = { plan: "FREE", role: "USER" };
  state.seatPlan = null;
});

describe("mayUseMcp", () => {
  it("refuses a free user while the paywall is on", async () => {
    expect(await mayUseMcp("user-1")).toBe(false);
  });

  it("allows a paid plan and an admin", async () => {
    state.user = { plan: "PRO", role: "USER" };
    expect(await mayUseMcp("user-1")).toBe(true);
    state.user = { plan: "FREE", role: "ADMIN" };
    expect(await mayUseMcp("user-1")).toBe(true);
  });

  it("allows a free user who holds a Klorn Teams seat", async () => {
    state.seatPlan = "TEAM";
    expect(await mayUseMcp("user-1")).toBe(true);
  });

  it("refuses a free user whose role is not set", async () => {
    state.user = { plan: "FREE", role: null };
    expect(await mayUseMcp("user-1")).toBe(false);
  });

  it("fails, and so allows nobody, when the user or the plan cannot be read", async () => {
    state.user = { plan: "PRO", role: "ADMIN" };
    const down = new Error("connection lost");
    vi.mocked(prisma.user.findUnique).mockRejectedValueOnce(down);
    await expect(mayUseMcp("user-1")).rejects.toBe(down);
    vi.mocked(effectivePlan).mockRejectedValueOnce(down);
    await expect(mayUseMcp("user-1")).rejects.toBe(down);
  });

  it("allows a free user while the paywall is off", async () => {
    state.paywall = false;
    expect(await mayUseMcp("user-1")).toBe(true);
  });

  it("refuses a user who no longer exists, whatever the paywall says", async () => {
    state.user = null;
    expect(await mayUseMcp("user-1")).toBe(false);
    state.paywall = false;
    expect(await mayUseMcp("user-1")).toBe(false);
  });
});
