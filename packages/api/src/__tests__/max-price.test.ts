/** What Max costs, on both sides of 1 April 2027 (billing/max-price.ts). */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dollars,
  MAX_LAUNCH_ENDS_AT,
  MAX_REGULAR_PRICE,
  maxPrice,
} from "../../../web/src/lib/pricing.js";
import {
  MAX_LAUNCH_ENDS_AT as API_ENDS_AT,
  expectedMaxCents,
  MAX_REGULAR_CENTS,
} from "../billing/plan-prices.js";

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const BEFORE = new Date("2027-04-01T06:59:59Z");
const AFTER = new Date("2027-04-01T07:00:00Z");
const paddle = (cents: number, over: Record<string, unknown> = {}) => ({
  id: "pri_max",
  status: "active",
  unit_price: { amount: String(cents), currency_code: "USD" },
  billing_cycle: { interval: "month", frequency: 1 },
  trial_period: null,
  ...over,
});

describe("what the card shows", () => {
  it("holds the same day and amount as the API", () => {
    expect(MAX_LAUNCH_ENDS_AT).toBe(API_ENDS_AT);
    expect(MAX_REGULAR_PRICE).toBe(dollars(MAX_REGULAR_CENTS));
  });

  it.each([
    [BEFORE, 4999, "$49.99", "$59.99"],
    [BEFORE, null, "$49.99", "$59.99"],
    [BEFORE, 5999, "$59.99", null],
    [AFTER, 4999, "$49.99", null],
    [AFTER, 5999, "$59.99", null],
    [AFTER, null, "$59.99", null],
  ])("at %s with %s cents charged", (now, charged, price, regular) => {
    expect(maxPrice(charged, now)).toEqual({
      price,
      cents: Math.round(Number(price.slice(1)) * 100),
      regular,
    });
  });
});

describe("what Paddle is held to", () => {
  it("is the launch price until the end, then either of the two", () => {
    expect(expectedMaxCents(paddle(5999), BEFORE)).toBe(4999);
    expect(expectedMaxCents(paddle(4999), AFTER)).toBe(4999);
    expect(expectedMaxCents(paddle(5999), AFTER)).toBe(5999);
    expect(expectedMaxCents(paddle(9999), AFTER)).toBe(4999);
  });
});

describe("the amount read from Paddle", () => {
  let asked = 0;
  let answer: () => Response;
  beforeEach(() => {
    vi.resetModules();
    asked = 0;
    answer = () => Response.json({ data: paddle(4999) });
    vi.stubEnv("PADDLE_API_KEY", "key");
    vi.stubEnv("PADDLE_MAX_PRICE_ID", "pri_max");
    vi.stubGlobal("fetch", async () => {
      asked += 1;
      return answer();
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers({ now: BEFORE, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const load = () => import("../billing/max-price.js");

  it("is asked once an hour, and at once for a purchase", async () => {
    const { maxPriceCents } = await load();
    expect([await maxPriceCents(), await maxPriceCents()]).toEqual([4999, 4999]);
    expect(asked).toBe(1);
    answer = () => Response.json({ data: paddle(5999) });
    expect(await maxPriceCents({ fresh: true })).toBe(5999);
    expect(await maxPriceCents()).toBe(5999);
    expect(asked).toBe(2);
  });

  it("stays the last known one through an outage", async () => {
    const { maxPriceCents } = await load();
    await maxPriceCents();
    answer = () => new Response("", { status: 503 });
    vi.setSystemTime(BEFORE.getTime() + 2 * 60 * 60 * 1000);
    expect(await maxPriceCents()).toBe(4999);
  });

  it("is nothing for a price that is not monthly US dollars, or not set", async () => {
    const { maxPriceCents, monthlyUsdCents } = await load();
    expect(monthlyUsdCents(paddle(4999, { billing_cycle: null }))).toBeNull();
    expect(
      monthlyUsdCents(paddle(4999, { unit_price: { amount: "4999", currency_code: "EUR" } })),
    ).toBeNull();
    expect(monthlyUsdCents(null)).toBeNull();
    vi.stubEnv("PADDLE_MAX_PRICE_ID", "");
    expect(await maxPriceCents()).toBeNull();
    expect(asked).toBe(0);
  });

  it("follows a price webhook without asking", async () => {
    const { maxPriceCents } = await load();
    const { checkPlanPaddlePriceEvent } = await import("../billing/paddle-plan-price-check.js");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.setSystemTime(AFTER);
    const result = checkPlanPaddlePriceEvent({ eventType: "price.updated", data: paddle(5999) });
    expect(result?.ok).toBe(true);
    expect(await maxPriceCents()).toBe(5999);
    expect(asked).toBe(0);
  });
});
