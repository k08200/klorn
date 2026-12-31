import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The boot check and the price webhook for the plans of 31 Dec 2026: the change
 * from the $29.99 Pro price to the $19.99 one, Max, extra usage, and the former
 * Pro prices. Paddle is never reached: fetch is injected.
 */

const captured = vi.hoisted(() => [] as Array<{ err: unknown; ctx: unknown }>);
vi.mock("../sentry.js", () => ({
  captureError: vi.fn((err: unknown, ctx: unknown) => captured.push({ err, ctx })),
}));

import {
  checkPlanPaddlePriceEvent,
  checkPlanPaddlePrices,
} from "../billing/paddle-plan-price-check.js";
import {
  checkPaddlePriceEvent,
  checkPaddlePriceMatchesAdvertised,
  compareProPaddlePrice,
} from "../billing/paddle-price-check.js";

function price(cents: number, over: Record<string, unknown> = {}) {
  return {
    id: "pri_x",
    status: "active",
    tax_mode: "internal",
    unit_price: { amount: String(cents), currency_code: "USD" },
    billing_cycle: { interval: "month", frequency: 1 },
    trial_period: null,
    ...over,
  };
}
const WEEK = { trial_period: { interval: "day", frequency: 7 } };

function serving(prices: Record<string, unknown>) {
  const asked: string[] = [];
  const impl = (async (url: string) => {
    const id = url.split("/").pop() ?? "";
    asked.push(id);
    return Response.json({ data: prices[id] });
  }) as unknown as typeof fetch;
  return { impl, asked };
}

beforeEach(() => {
  captured.length = 0;
  vi.stubEnv("PADDLE_API_KEY", "key");
  vi.stubEnv("PADDLE_ENV", "");
  vi.stubEnv("PADDLE_PRO_PRICE_ID", "pri_pro");
  for (const name of [
    "PADDLE_MAX_PRICE_ID",
    "PADDLE_EXTRA_USAGE_PRICE_ID",
    "PADDLE_PRO_PRICE_IDS_OLD",
  ]) {
    vi.stubEnv(name, "");
  }
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the Pro price during the change", () => {
  it("accepts the old price while the pages quote it, and no longer after that", () => {
    const old = price(2999, WEEK);
    expect(compareProPaddlePrice({ advertised: "$29.99", price: old })).toEqual({
      ok: true,
      problems: [],
    });
    const late = compareProPaddlePrice({ advertised: "$19.99", price: old });
    expect(late.ok).toBe(false);
    expect(late.problems.join()).toContain("charges more than");
  });

  it("accepts the new price before and after the pages change, with a note before", () => {
    const before = compareProPaddlePrice({ advertised: "$29.99", price: price(1999) });
    expect(before.ok).toBe(true);
    expect(before.note).toContain("publish the new pages now");
    expect(compareProPaddlePrice({ advertised: "$19.99", price: price(1999) })).toEqual({
      ok: true,
      problems: [],
    });
  });

  it("refuses a trial on the new price, and any third amount", () => {
    for (const advertised of ["$29.99", "$19.99"]) {
      const trial = compareProPaddlePrice({ advertised, price: price(1999, WEEK) });
      expect(trial.problems.join()).toContain("must have none");
      expect(compareProPaddlePrice({ advertised, price: price(2499, WEEK) }).ok).toBe(false);
    }
    // Pages below the new price would be billed above their quote.
    expect(compareProPaddlePrice({ advertised: "$8.99", price: price(1999) }).ok).toBe(false);
    expect(compareProPaddlePrice({ advertised: "$29.99", price: null }).ok).toBe(false);
    expect(compareProPaddlePrice({ advertised: "?", price: price(1999) }).ok).toBe(false);
  });

  it("warns instead of alerting, at boot and on the webhook", async () => {
    const { impl } = serving({ pri_pro: price(1999) });
    await checkPaddlePriceMatchesAdvertised({ advertised: "$29.99", fetchImpl: impl });
    checkPaddlePriceEvent({
      eventType: "price.updated",
      data: price(1999, { id: "pri_pro" }),
      advertised: "$29.99",
    });
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(captured).toEqual([]);
  });
});

describe("Max, extra usage and the former Pro prices", () => {
  it("asks nothing while none is set", async () => {
    const { impl, asked } = serving({});
    expect(await checkPlanPaddlePrices({ fetchImpl: impl })).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("passes the right prices, and a former one that is archived", async () => {
    vi.stubEnv("PADDLE_MAX_PRICE_ID", "pri_max");
    vi.stubEnv("PADDLE_EXTRA_USAGE_PRICE_ID", "pri_extra");
    vi.stubEnv("PADDLE_PRO_PRICE_IDS_OLD", " pri_old , pri_pro,");
    const { impl, asked } = serving({
      pri_max: price(4999),
      pri_extra: price(1000, { billing_cycle: null }),
      pri_old: price(2999, { ...WEEK, status: "archived" }),
    });
    const checks = await checkPlanPaddlePrices({ fetchImpl: impl });
    expect(asked).toEqual(["pri_max", "pri_extra", "pri_old"]);
    expect(checks.every((check) => check.result?.ok)).toBe(true);
    expect(captured).toEqual([]);
  });

  it.each([
    ["PADDLE_MAX_PRICE_ID", price(1999), "charges less than"],
    ["PADDLE_MAX_PRICE_ID", price(4999, WEEK), "must have none"],
    ["PADDLE_MAX_PRICE_ID", price(4999, { status: "archived" }), "archived"],
    ["PADDLE_EXTRA_USAGE_PRICE_ID", price(1000), "one-time"],
    ["PADDLE_PRO_PRICE_IDS_OLD", price(3999), "charges more than"],
  ])("alerts for %s when Paddle disagrees", async (env, wrong, words) => {
    vi.stubEnv(env, "pri_x");
    const { impl } = serving({ pri_x: wrong });
    await checkPlanPaddlePrices({ fetchImpl: impl });
    const result = checkPlanPaddlePriceEvent({ eventType: "price.updated", data: wrong });
    expect(result?.problems.join()).toContain(words);
    expect(captured).toHaveLength(2);

    vi.stubEnv("PADDLE_ENV", "sandbox");
    await checkPlanPaddlePrices({ fetchImpl: impl });
    expect(captured).toHaveLength(2);
  });

  it("leaves other prices and other events alone", () => {
    vi.stubEnv("PADDLE_MAX_PRICE_ID", "pri_max");
    expect(checkPlanPaddlePriceEvent({ eventType: "price.updated", data: price(1) })).toBeNull();
    expect(checkPlanPaddlePriceEvent({ eventType: "product.updated", data: price(1) })).toBeNull();
    expect(checkPlanPaddlePriceEvent({ eventType: "price.updated", data: null })).toBeNull();
  });
});
