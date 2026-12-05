/**
 * Deleting an account stops the user's own Paddle subscription first. Once the
 * account row is gone nothing in Klorn names the subscription, so Paddle would
 * keep charging a card for an account that no longer exists.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock("../db.js", () => ({ prisma, db: prisma }));

const cancelPaddleSubscription = vi.hoisted(() => vi.fn());
vi.mock("../billing/paddle.js", async (importActual) => ({
  ...(await importActual<typeof import("../billing/paddle.js")>()),
  cancelPaddleSubscription,
}));
const getPaddleTeamSubscription = vi.hoisted(() => vi.fn());
vi.mock("../billing/paddle-team.js", () => ({ getPaddleTeamSubscription }));

const captureError = vi.hoisted(() => vi.fn());
vi.mock("../sentry.js", () => ({ captureError }));

import {
  cancelSubscriptionBeforeAccountDeletion,
  SUBSCRIPTION_CANCEL_FAILED,
  SubscriptionCancelError,
} from "../billing/cancel-on-account-deletion.js";
import { PaddleApiError } from "../billing/paddle.js";

const LIVE = { status: "active", scheduledChange: null, cancelEffectiveAt: null, items: [] };

function subscriber(subscriptionStatus: string | null, paddleSubscriptionId: string | null) {
  prisma.user.findUnique.mockResolvedValue({ paddleSubscriptionId, subscriptionStatus });
}

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  cancelPaddleSubscription.mockReset().mockResolvedValue({ effectiveAt: "2026-12-31T00:00:00Z" });
  getPaddleTeamSubscription.mockReset().mockResolvedValue(LIVE);
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => logged.mockRestore());

describe("cancelSubscriptionBeforeAccountDeletion", () => {
  it("reads the subscription of this user only", async () => {
    subscriber(null, null);
    await cancelSubscriptionBeforeAccountDeletion("user-1");
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "user-1" },
      select: { paddleSubscriptionId: true, subscriptionStatus: true },
    });
  });

  it("leaves an account without a subscription alone", async () => {
    subscriber(null, null);
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).resolves.toBeUndefined();
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it("leaves a missing account alone", async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(cancelSubscriptionBeforeAccountDeletion("gone")).resolves.toBeUndefined();
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it("does not call Paddle for a subscription that already ended", async () => {
    subscriber("canceled", "sub_1");
    await cancelSubscriptionBeforeAccountDeletion("user-1");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });

  it.each([
    "active",
    "trialing",
    "past_due",
    "paused",
  ])("cancels a %s subscription at once, with a time limit, before anything is deleted", async (status) => {
    // Immediately, not at the period end: Paddle refuses a period-end cancel
    // on a paused subscription, and keeps collecting a past_due one's overdue
    // payment until the period ends.
    subscriber(status, "sub_1");
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).resolves.toBeUndefined();
    expect(cancelPaddleSubscription).toHaveBeenCalledWith("sub_1", {
      effectiveFrom: "immediately",
      timeoutMs: expect.any(Number),
    });
    expect(getPaddleTeamSubscription).not.toHaveBeenCalled();
    expect(captureError).not.toHaveBeenCalled();
  });

  it("goes ahead when the cancel was refused because Paddle already has it ending", async () => {
    subscriber("active", "sub_1");
    cancelPaddleSubscription.mockRejectedValue(new PaddleApiError(400, "some_code", "refused"));
    getPaddleTeamSubscription.mockResolvedValue({
      ...LIVE,
      scheduledChange: "cancel",
      cancelEffectiveAt: "2026-12-31T00:00:00Z",
    });
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).resolves.toBeUndefined();
    expect(getPaddleTeamSubscription).toHaveBeenCalledWith("sub_1", {
      timeoutMs: expect.any(Number),
    });
    expect(captureError).not.toHaveBeenCalled();
  });

  it("stops the deletion when a past_due subscription only has a period-end cancel", async () => {
    // Paddle keeps collecting the overdue payment until that cancel takes effect.
    subscriber("past_due", "sub_1");
    cancelPaddleSubscription.mockRejectedValue(new PaddleApiError(400, null, "refused"));
    getPaddleTeamSubscription.mockResolvedValue({
      ...LIVE,
      status: "past_due",
      scheduledChange: "cancel",
    });
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).rejects.toBeInstanceOf(
      SubscriptionCancelError,
    );
  });

  it("goes ahead when Paddle says the subscription is already canceled", async () => {
    subscriber("active", "sub_1");
    cancelPaddleSubscription.mockRejectedValue(new PaddleApiError(400, null, "refused"));
    getPaddleTeamSubscription.mockResolvedValue({ ...LIVE, status: "canceled" });
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).resolves.toBeUndefined();
  });

  it("stops the deletion when the subscription still renews", async () => {
    subscriber("active", "sub_1");
    const refused = new PaddleApiError(500, null, "Paddle API /subscriptions/sub_1/cancel failed");
    cancelPaddleSubscription.mockRejectedValue(refused);
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).rejects.toBeInstanceOf(
      SubscriptionCancelError,
    );
    expect(captureError).toHaveBeenCalledTimes(1);
    const [reported, context] = captureError.mock.calls[0] ?? [];
    // Sentry gets a fresh error built from the label, never Paddle's text.
    expect(reported).not.toBe(refused);
    expect(context).toMatchObject({
      tags: { scope: "account-deletion.subscription", userId: "user-1" },
    });
  });

  it("stops the deletion when the scheduled change is not a cancel", async () => {
    subscriber("active", "sub_1");
    cancelPaddleSubscription.mockRejectedValue(new PaddleApiError(400, null, "refused"));
    getPaddleTeamSubscription.mockResolvedValue({ ...LIVE, scheduledChange: "pause" });
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).rejects.toBeInstanceOf(
      SubscriptionCancelError,
    );
  });

  it("stops the deletion when Paddle cannot be reached at all", async () => {
    subscriber("trialing", "sub_1");
    cancelPaddleSubscription.mockRejectedValue(
      new Error("The operation was aborted due to timeout"),
    );
    getPaddleTeamSubscription.mockRejectedValue(new Error("fetch failed"));
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).rejects.toBeInstanceOf(
      SubscriptionCancelError,
    );
    expect(captureError).toHaveBeenCalledTimes(1);
  });

  it("goes ahead, and reports it, when Paddle has no such subscription", async () => {
    // A stored id Paddle does not know (a sandbox leftover, say) bills nobody;
    // refusing would block this account's deletion for good.
    subscriber("active", "sub_1");
    cancelPaddleSubscription.mockRejectedValue(
      new PaddleApiError(404, "entity_not_found", "not found"),
    );
    getPaddleTeamSubscription.mockRejectedValue(
      new PaddleApiError(404, "entity_not_found", "not found"),
    );
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).resolves.toBeUndefined();
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(captureError.mock.calls[0]?.[1]).toMatchObject({
      tags: { scope: "account-deletion.subscription-missing", userId: "user-1" },
    });
  });

  it("does not read any other refusal of the record as a missing subscription", async () => {
    subscriber("active", "sub_1");
    cancelPaddleSubscription.mockRejectedValue(new PaddleApiError(403, "forbidden", "forbidden"));
    getPaddleTeamSubscription.mockRejectedValue(new PaddleApiError(403, "forbidden", "forbidden"));
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).rejects.toBeInstanceOf(
      SubscriptionCancelError,
    );
  });

  it("lets a failed account read stop the deletion as it is", async () => {
    prisma.user.findUnique.mockRejectedValue(new Error("pool exhausted"));
    await expect(cancelSubscriptionBeforeAccountDeletion("user-1")).rejects.toThrow(
      "pool exhausted",
    );
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
  });
});

describe("SubscriptionCancelError", () => {
  it("answers with a fixed code and message that carry nothing from Paddle", () => {
    const error = new SubscriptionCancelError();
    expect(SUBSCRIPTION_CANCEL_FAILED).toBe("SUBSCRIPTION_CANCEL_FAILED");
    expect(error.responseBody).toEqual({
      error:
        "Your subscription could not be cancelled, so your account was not deleted. Try again later.",
      code: SUBSCRIPTION_CANCEL_FAILED,
    });
    expect(error.message).not.toMatch(/sub_|Paddle API/);
  });
});
