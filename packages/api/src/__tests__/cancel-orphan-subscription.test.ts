/**
 * A Paddle subscription whose Klorn account no longer exists (the user paid,
 * then deleted the account before the webhook landed) is cancelled at once.
 * Nothing else is: an event without custom_data, a live account, an ended
 * subscription and a team subscription are left alone.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findFirst: vi.fn() },
  organization: { findUnique: vi.fn() },
}));
vi.mock("../db.js", () => ({ prisma, db: prisma }));

const cancelPaddleSubscription = vi.hoisted(() => vi.fn());
vi.mock("../billing/paddle.js", async (importActual) => ({
  ...(await importActual<typeof import("../billing/paddle.js")>()),
  cancelPaddleSubscription,
}));
const getPaddleTeamSubscription = vi.hoisted(() => vi.fn());
vi.mock("../billing/paddle-team.js", async (importActual) => ({
  ...(await importActual<typeof import("../billing/paddle-team.js")>()),
  getPaddleTeamSubscription,
}));

const captureError = vi.hoisted(() => vi.fn());
vi.mock("../sentry.js", () => ({ captureError }));

import { cancelOrphanSubscription } from "../billing/cancel-orphan-subscription.js";
import { PaddleApiError } from "../billing/paddle.js";
import { TEAM_SEATS_KIND } from "../billing/paddle-team.js";

const DELETED_USER = "22222222-2222-4222-8222-222222222222";
const LIVE = { status: "active", scheduledChange: null, cancelEffectiveAt: null, items: [] };
const PADDLE_TEXT = "Paddle API /subscriptions/sub_1/cancel failed: 500 secret-ish body";

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    status: "active",
    customer_id: "ctm_1",
    custom_data: { userId: DELETED_USER },
    ...overrides,
  };
}

function orphanScopeReports() {
  return captureError.mock.calls.filter(
    ([, context]) => context?.tags?.scope === "paddle.webhook.orphan-cancel",
  );
}

let errorLog: ReturnType<typeof vi.spyOn>;
let warnLog: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  process.env.PADDLE_CANCEL_ORPHANS_ENABLED = "true";
  prisma.user.findUnique.mockReset().mockResolvedValue(null);
  prisma.user.findFirst.mockReset().mockResolvedValue(null);
  prisma.organization.findUnique.mockReset().mockResolvedValue(null);
  cancelPaddleSubscription.mockReset().mockResolvedValue({ effectiveAt: null });
  getPaddleTeamSubscription.mockReset().mockResolvedValue(LIVE);
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.PADDLE_CANCEL_ORPHANS_ENABLED;
  errorLog.mockRestore();
  warnLog.mockRestore();
});

describe("cancelOrphanSubscription while PADDLE_CANCEL_ORPHANS_ENABLED is off", () => {
  // A staging or restored database, or a second deployment on the same Paddle
  // account, sees live subscriptions with no account behind them: off, the
  // webhook only reports them, exactly as before this module existed.
  it.each([
    ["unset", undefined],
    ["false", "false"],
    ["empty", ""],
  ])("cancels nothing and reads nothing when the flag is %s", async (_label, value) => {
    if (value === undefined) delete process.env.PADDLE_CANCEL_ORPHANS_ENABLED;
    else process.env.PADDLE_CANCEL_ORPHANS_ENABLED = value;
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("off");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
    expect(getPaddleTeamSubscription).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
    expect(prisma.organization.findUnique).not.toHaveBeenCalled();
  });

  it("can't turn a reported event into a failure: a broken database is never read", async () => {
    delete process.env.PADDLE_CANCEL_ORPHANS_ENABLED;
    prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("off");
  });
});

describe("cancelOrphanSubscription", () => {
  it("cancels at once when the userId at checkout has no account and no customer match", async () => {
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("cancelled");
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: DELETED_USER },
      select: { id: true },
    });
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { paddleCustomerId: "ctm_1" },
      select: { id: true },
    });
    expect(cancelPaddleSubscription).toHaveBeenCalledTimes(1);
    expect(cancelPaddleSubscription).toHaveBeenCalledWith("sub_1", {
      effectiveFrom: "immediately",
      timeoutMs: expect.any(Number),
    });
    // A cancel and the read after a refusal fit Paddle's webhook deadline.
    const [, options] = cancelPaddleSubscription.mock.calls[0] ?? [];
    expect((options as { timeoutMs: number }).timeoutMs).toBeLessThanOrEqual(2_000);
    expect(orphanScopeReports()).toHaveLength(0);
  });

  it.each([
    "trialing",
    "past_due",
    "paused",
  ])("cancels a %s subscription too: it is not canceled yet", async (status) => {
    await expect(cancelOrphanSubscription("evt_1", event({ status }))).resolves.toBe("cancelled");
    expect(cancelPaddleSubscription).toHaveBeenCalledTimes(1);
  });

  it("cancels when the event carries no customer id", async () => {
    await expect(
      cancelOrphanSubscription("evt_1", event({ customer_id: undefined })),
    ).resolves.toBe("cancelled");
    // Only the subscription-id lookup: there is no customer to look up.
    expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { paddleSubscriptionId: "sub_1" },
      select: { id: true },
    });
  });

  it.each([
    ["absent", undefined],
    ["null", null],
    ["without a userId", {}],
  ])("leaves the subscription alone when custom_data is %s", async (_label, customData) => {
    // Possibly one the founder created by hand in Paddle: report only.
    await expect(
      cancelOrphanSubscription("evt_1", event({ custom_data: customData })),
    ).resolves.toBe("skipped");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it.each([
    "not-a-uuid",
    "$RCAnonymousID:abc",
    42,
  ])("leaves the subscription alone when the userId is malformed (%s)", async (userId) => {
    await expect(
      cancelOrphanSubscription("evt_1", event({ custom_data: { userId } })),
    ).resolves.toBe("skipped");
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it("leaves the subscription alone when the account exists", async () => {
    prisma.user.findUnique.mockResolvedValue({ id: DELETED_USER });
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("skipped");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it("leaves the subscription alone when another account holds the Paddle customer", async () => {
    prisma.user.findFirst.mockResolvedValue({ id: "33333333-3333-4333-8333-333333333333" });
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("skipped");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it("leaves the subscription alone when another account holds its id", async () => {
    // Moved by hand to a live account whose customer id is not stored yet.
    prisma.user.findFirst.mockImplementation(async (query: { where: Record<string, unknown> }) =>
      query.where.paddleSubscriptionId === "sub_1"
        ? { id: "44444444-4444-4444-8444-444444444444" }
        : null,
    );
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("skipped");
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { paddleSubscriptionId: "sub_1" },
      select: { id: true },
    });
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it.each([
    "canceled",
    "",
    undefined,
  ])("leaves a subscription that bills no more alone (status %s)", async (status) => {
    await expect(cancelOrphanSubscription("evt_1", event({ status }))).resolves.toBe("skipped");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it("leaves an event without a subscription id alone", async () => {
    await expect(cancelOrphanSubscription("evt_1", event({ id: undefined }))).resolves.toBe(
      "skipped",
    );
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it("leaves a team subscription alone (by custom_data kind)", async () => {
    const team = event({ custom_data: { userId: DELETED_USER, kind: TEAM_SEATS_KIND } });
    await expect(cancelOrphanSubscription("evt_1", team)).resolves.toBe("skipped");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it("leaves a team subscription alone (an organization holds the id)", async () => {
    prisma.organization.findUnique.mockResolvedValue({ id: "org_1" });
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("skipped");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it("asks for a redelivery, and reports it, when Paddle cannot be reached", async () => {
    const timeout = new Error(PADDLE_TEXT);
    cancelPaddleSubscription.mockRejectedValue(timeout);
    getPaddleTeamSubscription.mockRejectedValue(new Error("fetch failed"));
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("retry");
    // Paddle unreachable: no second call that would outlast the webhook deadline.
    expect(getPaddleTeamSubscription).not.toHaveBeenCalled();
    const reports = orphanScopeReports();
    expect(reports).toHaveLength(1);
    const [reported, context] = reports[0] ?? [];
    // A fresh error built from the label: never Paddle's words.
    expect(reported).not.toBe(timeout);
    expect(String((reported as Error).message)).not.toContain("secret-ish");
    expect(JSON.stringify(context)).not.toContain("secret-ish");
    expect(context).toMatchObject({
      extra: { eventId: "evt_1", subscriptionId: "sub_1", userId: DELETED_USER, retry: true },
    });
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("secret-ish");
  });

  it.each([
    401, 403, 409, 429, 500, 503,
  ])("asks for a redelivery when Paddle answers %i", async (status) => {
    cancelPaddleSubscription.mockRejectedValue(new PaddleApiError(status, null, PADDLE_TEXT));
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("retry");
    expect(orphanScopeReports()).toHaveLength(1);
  });

  it("reports, without asking for a redelivery, a refusal that a retry would not change", async () => {
    cancelPaddleSubscription.mockRejectedValue(new PaddleApiError(400, "bad_request", PADDLE_TEXT));
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("reported");
    expect(getPaddleTeamSubscription).toHaveBeenCalledWith("sub_1", {
      timeoutMs: expect.any(Number),
    });
    const reports = orphanScopeReports();
    expect(reports).toHaveLength(1);
    expect(reports[0]?.[1]).toMatchObject({ extra: { retry: false } });
    expect(JSON.stringify(reports)).not.toContain("secret-ish");
  });

  it("treats a refused cancel of a subscription Paddle already ended as done", async () => {
    cancelPaddleSubscription.mockRejectedValue(new PaddleApiError(400, null, PADDLE_TEXT));
    getPaddleTeamSubscription.mockResolvedValue({ ...LIVE, status: "canceled" });
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("cancelled");
    expect(orphanScopeReports()).toHaveLength(0);
  });

  it("treats a subscription Paddle does not know as done", async () => {
    cancelPaddleSubscription.mockRejectedValue(new PaddleApiError(404, "entity_not_found", "x"));
    getPaddleTeamSubscription.mockRejectedValue(new PaddleApiError(404, "entity_not_found", "x"));
    await expect(cancelOrphanSubscription("evt_1", event())).resolves.toBe("cancelled");
    expect(orphanScopeReports()).toHaveLength(0);
  });

  it("is harmless across the several events one checkout sends", async () => {
    // created, activated and updated all carry status active. The first cancel
    // ends the subscription; Paddle may accept or refuse the next ones.
    cancelPaddleSubscription
      .mockResolvedValueOnce({ effectiveAt: null })
      .mockResolvedValueOnce({ effectiveAt: null })
      .mockRejectedValueOnce(new PaddleApiError(400, null, PADDLE_TEXT));
    getPaddleTeamSubscription.mockResolvedValue({ ...LIVE, status: "canceled" });
    const results = [];
    for (const eventId of ["evt_created", "evt_activated", "evt_updated"]) {
      results.push(await cancelOrphanSubscription(eventId, event()));
    }
    expect(results).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(orphanScopeReports()).toHaveLength(0);
    // The canceled event that follows is left alone.
    await expect(
      cancelOrphanSubscription("evt_canceled", event({ status: "canceled" })),
    ).resolves.toBe("skipped");
    expect(cancelPaddleSubscription).toHaveBeenCalledTimes(3);
  });

  it("lets a failed account read throw, so the webhook's own retry contract applies", async () => {
    prisma.user.findUnique.mockRejectedValue(new Error("pool exhausted"));
    await expect(cancelOrphanSubscription("evt_1", event())).rejects.toThrow("pool exhausted");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });
});
