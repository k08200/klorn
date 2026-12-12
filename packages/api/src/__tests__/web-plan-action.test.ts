// Which billing call to action a subscriber sees (packages/web/src/lib/
// subscription.ts planAction). It reads the provider's subscription status,
// not only user.plan: the Paddle webhook drops a past_due or paused account to
// FREE, and a FREE plan used to mean "Start 7-day free trial" — a second
// subscription for someone whose first one only needs a new card. Run from the
// api suite because the web package has no unit-test runner.
import { describe, expect, it } from "vitest";
import { isAlreadySubscribedRefusal } from "../../../web/src/lib/entitlement";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { PLAN_ACTION_LABEL_KEYS, planAction } from "../../../web/src/lib/subscription";

describe("planAction", () => {
  it("asks a past_due subscriber to update the payment method, whatever the plan says", () => {
    expect(planAction({ subscriptionStatus: "past_due", plan: "FREE" })).toBe("updatePayment");
    expect(planAction({ subscriptionStatus: "past_due", plan: "PRO" })).toBe("updatePayment");
  });

  it("sends a paused subscriber to manage the subscription, not to a new trial", () => {
    expect(planAction({ subscriptionStatus: "paused", plan: "FREE" })).toBe("manage");
  });

  it("offers manage to an active or trialing subscriber", () => {
    expect(planAction({ subscriptionStatus: "active", plan: "PRO" })).toBe("manage");
    expect(planAction({ subscriptionStatus: "trialing", plan: "PRO" })).toBe("manage");
  });

  it("offers manage while the plan still lags a live status (webhook not applied yet)", () => {
    expect(planAction({ subscriptionStatus: "trialing", plan: "FREE" })).toBe("manage");
  });

  it("offers manage to a paid plan with no web subscription (IAP, comp, Enterprise)", () => {
    expect(planAction({ subscriptionStatus: null, plan: "PRO" })).toBe("manage");
    expect(planAction({ subscriptionStatus: null, plan: "ENTERPRISE" })).toBe("manage");
    expect(planAction({ subscriptionStatus: null, plan: "TEAM" })).toBe("manage");
  });

  it("offers the trial only with no subscription or a canceled one", () => {
    expect(planAction({ subscriptionStatus: null, plan: "FREE" })).toBe("startTrial");
    expect(planAction({ subscriptionStatus: undefined, plan: "FREE" })).toBe("startTrial");
    expect(planAction({ subscriptionStatus: "canceled", plan: "FREE" })).toBe("startTrial");
  });

  it("never offers the trial to a live, past_due or paused subscription", () => {
    for (const subscriptionStatus of ["active", "trialing", "past_due", "paused"]) {
      for (const plan of ["FREE", "PRO", undefined]) {
        expect(planAction({ subscriptionStatus, plan })).not.toBe("startTrial");
      }
    }
  });

  it("has a translated label for every action in en, ko and zh", () => {
    const tables: Record<string, Record<string, string>> = { en, ko, zh };
    for (const key of Object.values(PLAN_ACTION_LABEL_KEYS)) {
      for (const [name, table] of Object.entries(tables)) {
        expect(table[key], `${name} ${key}`).toBeTruthy();
      }
    }
  });
});

describe("isAlreadySubscribedRefusal", () => {
  const apiError = (status: number, body: string) => new Error(`API ${status}: ${body}`);
  const body = JSON.stringify({ error: "already", code: "ALREADY_SUBSCRIBED" });

  it("recognises the checkout route's 409 ALREADY_SUBSCRIBED", () => {
    expect(isAlreadySubscribedRefusal(apiError(409, body))).toBe(true);
  });

  it("ignores other statuses and codes", () => {
    expect(isAlreadySubscribedRefusal(apiError(400, body))).toBe(false);
    expect(isAlreadySubscribedRefusal(apiError(409, JSON.stringify({ code: "OTHER" })))).toBe(
      false,
    );
    expect(isAlreadySubscribedRefusal(new Error("network"))).toBe(false);
  });
});
