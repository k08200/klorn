import { describe, expect, it } from "vitest";
import { subscriptionSummary, trialEndOf } from "../billing/trial-state.js";

const END = new Date("2026-12-15T03:00:00.000Z");
const CANCEL = new Date("2026-12-15T03:00:00.000Z");

describe("trialEndOf", () => {
  it("is Paddle's next billing date while trialing", () => {
    expect(
      trialEndOf({
        subscriptionStatus: "trialing",
        subscriptionRenewsAt: END,
        subscriptionCancelAt: null,
      }),
    ).toEqual(END);
  });

  it("is the cancel date when a cancel is scheduled during the trial (Paddle nulls next_billed_at)", () => {
    expect(
      trialEndOf({
        subscriptionStatus: "trialing",
        subscriptionRenewsAt: null,
        subscriptionCancelAt: CANCEL,
      }),
    ).toEqual(CANCEL);
  });

  it("is null once the subscription is past its trial or has none", () => {
    for (const status of ["active", "past_due", "paused", "canceled", null]) {
      expect(
        trialEndOf({
          subscriptionStatus: status,
          subscriptionRenewsAt: END,
          subscriptionCancelAt: null,
        }),
      ).toBeNull();
    }
  });
});

describe("subscriptionSummary", () => {
  it("is null for a user who never subscribed", () => {
    expect(
      subscriptionSummary({
        subscriptionStatus: null,
        subscriptionRenewsAt: null,
        subscriptionCancelAt: null,
      }),
    ).toBeNull();
  });

  it("reports a renewing trial with its end", () => {
    expect(
      subscriptionSummary({
        subscriptionStatus: "trialing",
        subscriptionRenewsAt: END,
        subscriptionCancelAt: null,
      }),
    ).toEqual({ status: "trialing", trialEndsAt: END.toISOString(), willRenew: true });
  });

  it("reports a trial with a scheduled cancel as not renewing, end still known", () => {
    expect(
      subscriptionSummary({
        subscriptionStatus: "trialing",
        subscriptionRenewsAt: null,
        subscriptionCancelAt: CANCEL,
      }),
    ).toEqual({ status: "trialing", trialEndsAt: CANCEL.toISOString(), willRenew: false });
  });

  it("reports an active subscription with no trial end", () => {
    expect(
      subscriptionSummary({
        subscriptionStatus: "active",
        subscriptionRenewsAt: END,
        subscriptionCancelAt: null,
      }),
    ).toEqual({ status: "active", trialEndsAt: null, willRenew: true });
  });
});
