import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

const ENV_KEYS = ["PADDLE_API_KEY", "PADDLE_PRO_PRICE_ID", "PADDLE_ENV"] as const;
const ORIGINAL: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) ORIGINAL[k] = process.env[k];

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (ORIGINAL[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL[k];
  }
  vi.unstubAllGlobals();
});

function sign(rawBody: string, secret: string, ts: number): string {
  const h1 = crypto.createHmac("sha256", secret).update(`${ts}:${rawBody}`).digest("hex");
  return `ts=${ts};h1=${h1}`;
}

describe("isPaddleConfigured", () => {
  it("is false with no env at all", async () => {
    delete process.env.PADDLE_API_KEY;
    delete process.env.PADDLE_PRO_PRICE_ID;
    const { isPaddleConfigured } = await import("../billing/paddle.js");
    expect(isPaddleConfigured()).toBe(false);
  });

  it("is false with only the API key (no price)", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    delete process.env.PADDLE_PRO_PRICE_ID;
    const { isPaddleConfigured } = await import("../billing/paddle.js");
    expect(isPaddleConfigured()).toBe(false);
  });

  it("is true with API key and PRO price id", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    const { isPaddleConfigured } = await import("../billing/paddle.js");
    expect(isPaddleConfigured()).toBe(true);
  });
});

describe("verifyPaddleSignature", () => {
  const secret = "pdl_ntfset_secret";
  const body = '{"event_id":"evt_1","event_type":"subscription.activated"}';
  const nowMs = 1_700_000_000_000;
  const ts = Math.floor(nowMs / 1000);

  it("accepts a valid signature", async () => {
    const { verifyPaddleSignature } = await import("../billing/paddle.js");
    expect(verifyPaddleSignature(body, sign(body, secret, ts), secret, nowMs)).toBe(true);
  });

  it("rejects a signature computed with a different secret", async () => {
    const { verifyPaddleSignature } = await import("../billing/paddle.js");
    expect(verifyPaddleSignature(body, sign(body, "wrong", ts), secret, nowMs)).toBe(false);
  });

  it("rejects when the body was tampered with", async () => {
    const { verifyPaddleSignature } = await import("../billing/paddle.js");
    const sig = sign(body, secret, ts);
    expect(verifyPaddleSignature(`${body} `, sig, secret, nowMs)).toBe(false);
  });

  it("rejects a missing or malformed header", async () => {
    const { verifyPaddleSignature } = await import("../billing/paddle.js");
    expect(verifyPaddleSignature(body, undefined, secret, nowMs)).toBe(false);
    expect(verifyPaddleSignature(body, "", secret, nowMs)).toBe(false);
    expect(verifyPaddleSignature(body, "garbage", secret, nowMs)).toBe(false);
    expect(verifyPaddleSignature(body, "ts=abc;h1=", secret, nowMs)).toBe(false);
  });

  it("rejects a stale timestamp (replay guard)", async () => {
    const { verifyPaddleSignature } = await import("../billing/paddle.js");
    const staleTs = ts - 3600;
    expect(verifyPaddleSignature(body, sign(body, secret, staleTs), secret, nowMs)).toBe(false);
  });
});

/** What the transaction says it will charge. */
const PRO_PRICE = {
  unit_price: { amount: "1999", currency_code: "USD" },
  billing_cycle: { interval: "month", frequency: 1 },
  trial_period: null,
  tax_mode: "internal",
  status: "active",
};

describe("createPaddleCheckout", () => {
  it.each([
    ["the former price", { ...PRO_PRICE, unit_price: { amount: "2999", currency_code: "USD" } }],
    ["a price with a trial", { ...PRO_PRICE, trial_period: { interval: "day", frequency: 7 } }],
    ["no price at all", undefined],
  ])("hands out no checkout for %s", async (_name, price) => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    const url = "https://buy.paddle.com/txn_1";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 201,
        json: async () => ({ data: { items: [{ price }], checkout: { url } } }),
        text: async () => "",
      })),
    );
    const { createPaddleCheckout } = await import("../billing/paddle.js");
    await expect(createPaddleCheckout({ userId: "u-1", email: "t@e.com" })).rejects.toThrow(
      /not what the pages say/,
    );
  });

  it("POSTs a transaction with the PRO price and userId custom_data, returns the checkout url", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    delete process.env.PADDLE_ENV;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({
        data: { items: [{ price: PRO_PRICE }], checkout: { url: "https://buy.paddle.com/txn_1" } },
      }),
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { createPaddleCheckout } = await import("../billing/paddle.js");

    const url = await createPaddleCheckout({ userId: "u-1", email: "t@e.com" });

    expect(url).toBe("https://buy.paddle.com/txn_1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe("https://api.paddle.com/transactions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer pdl_test_key");
    const sent = JSON.parse(init.body as string);
    expect(sent.items).toEqual([{ price_id: "pri_123", quantity: 1 }]);
    expect(sent.custom_data).toEqual({ userId: "u-1" });
  });

  it("uses the sandbox API base when PADDLE_ENV=sandbox", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    process.env.PADDLE_ENV = "sandbox";
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({
        data: {
          items: [{ price: PRO_PRICE }],
          checkout: { url: "https://sandbox-buy.paddle.com/t" },
        },
      }),
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { createPaddleCheckout } = await import("../billing/paddle.js");
    await createPaddleCheckout({ userId: "u-1", email: "t@e.com" });
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
      "https://sandbox-api.paddle.com/transactions",
    );
  });

  it("throws on a non-2xx API response (no silent failure)", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 403,
        json: async () => ({}),
        text: async () => "forbidden",
      })),
    );
    const { createPaddleCheckout } = await import("../billing/paddle.js");
    await expect(createPaddleCheckout({ userId: "u-1", email: "t@e.com" })).rejects.toThrow(/403/);
  });

  it("throws when the response has no checkout url (default payment link not configured)", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 201,
        json: async () => ({ data: { items: [{ price: PRO_PRICE }], checkout: { url: null } } }),
        text: async () => "",
      })),
    );
    const { createPaddleCheckout } = await import("../billing/paddle.js");
    await expect(createPaddleCheckout({ userId: "u-1", email: "t@e.com" })).rejects.toThrow(
      /checkout url/i,
    );
  });
});

describe("cancelPaddleSubscription", () => {
  it("POSTs a period-end cancel and returns the scheduled effective date", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    delete process.env.PADDLE_ENV;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          status: "active",
          scheduled_change: { action: "cancel", effective_at: "2026-09-21T00:00:00Z" },
        },
      }),
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { cancelPaddleSubscription } = await import("../billing/paddle.js");

    const result = await cancelPaddleSubscription("sub_1");

    expect(result.effectiveAt).toBe("2026-09-21T00:00:00Z");
    const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe("https://api.paddle.com/subscriptions/sub_1/cancel");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ effective_from: "next_billing_period" });
  });

  it("cancels at once when asked to", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: { status: "canceled", scheduled_change: null } }),
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { cancelPaddleSubscription } = await import("../billing/paddle.js");

    await cancelPaddleSubscription("sub_1", { effectiveFrom: "immediately" });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ effective_from: "immediately" });
  });

  it("falls back to the current billing period end when no scheduled_change is returned", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: { current_billing_period: { ends_at: "2026-09-01T00:00:00Z" } },
        }),
        text: async () => "",
      })),
    );
    const { cancelPaddleSubscription } = await import("../billing/paddle.js");
    expect((await cancelPaddleSubscription("sub_1")).effectiveAt).toBe("2026-09-01T00:00:00Z");
  });

  it("throws on a non-2xx API response (no silent failure)", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({}),
        text: async () => "conflict",
      })),
    );
    const { cancelPaddleSubscription } = await import("../billing/paddle.js");
    await expect(cancelPaddleSubscription("sub_1")).rejects.toThrow(/409/);
  });
});

describe("undoPaddleCancellation", () => {
  it("PATCHes the subscription with scheduled_change:null", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    delete process.env.PADDLE_ENV;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: { status: "active", scheduled_change: null, next_billed_at: "2026-09-21T00:00:00Z" },
      }),
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { undoPaddleCancellation } = await import("../billing/paddle.js");

    const result = await undoPaddleCancellation("sub_1");

    expect(result.renewsAt).toBe("2026-09-21T00:00:00Z");

    const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe("https://api.paddle.com/subscriptions/sub_1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ scheduled_change: null });
  });
});

describe("createPaddlePortalUrl", () => {
  it("creates a customer portal session and returns the overview url", async () => {
    process.env.PADDLE_API_KEY = "pdl_test_key";
    process.env.PADDLE_PRO_PRICE_ID = "pri_123";
    delete process.env.PADDLE_ENV;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({
        data: { urls: { general: { overview: "https://customer-portal.paddle.com/x" } } },
      }),
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { createPaddlePortalUrl } = await import("../billing/paddle.js");

    const url = await createPaddlePortalUrl("ctm_1");

    expect(url).toBe("https://customer-portal.paddle.com/x");
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
      "https://api.paddle.com/customers/ctm_1/portal-sessions",
    );
  });
});
