// After a Paddle checkout completes, /billing must say what happened instead of
// reloading once and showing a FREE plan with "Start 7-day free trial" again
// whenever the webhook is slower than 1.5 s. The return url carries a
// `checkout=done` marker; the page polls /api/billing/status with backoff for
// up to ~30 s and keeps the trial button hidden until the answer is in. Pure
// helpers: packages/web/src/lib/checkout-return.ts. Run from the api suite
// because the web package has no unit-test runner.
import { describe, expect, it, vi } from "vitest";
import {
  CHECKOUT_POLL_DELAYS_MS,
  checkoutConfirmationLine,
  checkoutReturnUrl,
  isCheckoutReturn,
  isProConfirmed,
  pollCheckoutStatus,
  withoutCheckoutMarker,
} from "../../../web/src/lib/checkout-return";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";

describe("checkoutReturnUrl", () => {
  it("strips Paddle's _ptxn and adds the checkout=done marker", () => {
    expect(checkoutReturnUrl("https://app.klorn.ai/billing?_ptxn=txn_1")).toBe(
      "/billing?checkout=done",
    );
  });

  it("keeps every other param and the hash", () => {
    expect(checkoutReturnUrl("https://app.klorn.ai/billing?ref=mac&_ptxn=txn_1#plans")).toBe(
      "/billing?ref=mac&checkout=done#plans",
    );
  });

  it("does not duplicate an existing marker", () => {
    expect(checkoutReturnUrl("https://app.klorn.ai/billing?checkout=done&_ptxn=txn_1")).toBe(
      "/billing?checkout=done",
    );
  });

  it("falls back to the billing page with the marker for an unparseable url", () => {
    expect(checkoutReturnUrl("not a url")).toBe("/billing?checkout=done");
  });
});

describe("isCheckoutReturn", () => {
  it("is true only for checkout=done", () => {
    expect(isCheckoutReturn(new URLSearchParams("checkout=done"))).toBe(true);
    expect(isCheckoutReturn(new URLSearchParams("checkout=1"))).toBe(false);
    expect(isCheckoutReturn(new URLSearchParams(""))).toBe(false);
  });
});

describe("withoutCheckoutMarker", () => {
  // The page strips the marker once it has read it: a reload, a bookmark or a
  // shared link must not restart "Confirming your payment…" (and hide the
  // trial button) for someone who did not just pay.
  it("removes only the marker", () => {
    expect(withoutCheckoutMarker("https://app.klorn.ai/billing?ref=mac&checkout=done#plans")).toBe(
      "/billing?ref=mac#plans",
    );
  });

  it("is null when there is nothing to strip", () => {
    expect(withoutCheckoutMarker("https://app.klorn.ai/billing")).toBeNull();
    expect(withoutCheckoutMarker("not a url")).toBeNull();
  });
});

describe("isProConfirmed", () => {
  it("is true once the subscription is active or trialing", () => {
    expect(isProConfirmed({ subscriptionStatus: "active" })).toBe(true);
    expect(isProConfirmed({ subscriptionStatus: "trialing" })).toBe(true);
  });

  it("is false before the webhook lands or for a payment problem", () => {
    expect(isProConfirmed({ subscriptionStatus: null })).toBe(false);
    expect(isProConfirmed({ subscriptionStatus: "past_due" })).toBe(false);
    expect(isProConfirmed({ subscriptionStatus: "canceled" })).toBe(false);
  });
});

describe("checkoutConfirmationLine", () => {
  it("names the first charge date during a trial", () => {
    expect(
      checkoutConfirmationLine(
        { subscriptionStatus: "trialing", renewsAt: "2026-12-12T10:00:00Z" },
        "en",
      ),
    ).toEqual({ key: "billing.checkout.activeTrial", date: "Dec 12, 2026" });
  });

  it("names the renewal date for an active subscription", () => {
    expect(
      checkoutConfirmationLine(
        { subscriptionStatus: "active", renewsAt: "2027-01-05T10:00:00Z" },
        "en",
      ),
    ).toEqual({ key: "billing.checkout.activeRenews", date: "Jan 5, 2027" });
  });

  it("says Pro is active without a date when the provider sent none", () => {
    expect(
      checkoutConfirmationLine({ subscriptionStatus: "active", renewsAt: null }, "en"),
    ).toEqual({
      key: "billing.checkout.active",
    });
  });

  it("has every confirmation string in en, ko and zh with the {date} slot", () => {
    const tables: Record<string, Record<string, string>> = { en, ko, zh };
    const keys = [
      "billing.checkout.confirming",
      "billing.checkout.active",
      "billing.checkout.activeTrial",
      "billing.checkout.activeRenews",
      "billing.checkout.slow",
      "billing.checkout.checkAgain",
    ];
    for (const [name, table] of Object.entries(tables)) {
      for (const key of keys) expect(table[key], `${name} ${key}`).toBeTruthy();
      expect(table["billing.checkout.activeTrial"]).toContain("{date}");
      expect(table["billing.checkout.activeRenews"]).toContain("{date}");
    }
  });
});

describe("pollCheckoutStatus", () => {
  it("backs off and stays within about 30 seconds", () => {
    const total = CHECKOUT_POLL_DELAYS_MS.reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(30_000);
    expect(total).toBeGreaterThanOrEqual(20_000);
    for (let i = 1; i < CHECKOUT_POLL_DELAYS_MS.length; i++) {
      expect(CHECKOUT_POLL_DELAYS_MS[i]).toBeGreaterThanOrEqual(CHECKOUT_POLL_DELAYS_MS[i - 1]);
    }
  });

  it("stops at the first confirmed answer", async () => {
    const answers = [
      { subscriptionStatus: null },
      { subscriptionStatus: null },
      { subscriptionStatus: "trialing" },
    ];
    const fetchStatus = vi.fn(async () => answers.shift() ?? { subscriptionStatus: null });
    const sleep = vi.fn(async () => {});
    const result = await pollCheckoutStatus(fetchStatus, { sleep });
    expect(result).toEqual({ confirmed: true, status: { subscriptionStatus: "trialing" } });
    expect(fetchStatus).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual(CHECKOUT_POLL_DELAYS_MS.slice(0, 2));
  });

  it("gives up after the schedule with the last answer it got", async () => {
    const fetchStatus = vi.fn(async () => ({ subscriptionStatus: null }));
    const sleep = vi.fn(async () => {});
    const result = await pollCheckoutStatus(fetchStatus, { sleep });
    expect(result).toEqual({ confirmed: false, status: { subscriptionStatus: null } });
    expect(fetchStatus).toHaveBeenCalledTimes(CHECKOUT_POLL_DELAYS_MS.length + 1);
  });

  it("hands every answer to onStatus so the page renders the latest state", async () => {
    const answers = [{ subscriptionStatus: null }, { subscriptionStatus: "active" }];
    const seen: Array<string | null> = [];
    await pollCheckoutStatus(async () => answers.shift() ?? { subscriptionStatus: null }, {
      sleep: async () => {},
      onStatus: (s) => seen.push(s.subscriptionStatus),
    });
    expect(seen).toEqual([null, "active"]);
  });

  it("keeps polling through a failed fetch", async () => {
    const fetchStatus = vi
      .fn<() => Promise<{ subscriptionStatus: string | null }>>()
      .mockRejectedValueOnce(new Error("API 502: bad gateway"))
      .mockResolvedValueOnce({ subscriptionStatus: "active" });
    const result = await pollCheckoutStatus(fetchStatus, { sleep: async () => {} });
    expect(result.confirmed).toBe(true);
    expect(fetchStatus).toHaveBeenCalledTimes(2);
  });

  it("stops without another fetch once cancelled (page left)", async () => {
    let cancelled = false;
    const fetchStatus = vi.fn(async () => {
      cancelled = true;
      return { subscriptionStatus: null };
    });
    const result = await pollCheckoutStatus(fetchStatus, {
      sleep: async () => {},
      isCancelled: () => cancelled,
    });
    expect(result.confirmed).toBe(false);
    expect(fetchStatus).toHaveBeenCalledTimes(1);
  });
});
