// The direct "Start free trial" in the in-app Pro moments (paid-launch B1, B3,
// B4) opens the same checkout /billing opens: POST /api/billing/checkout, the
// returned URL checked against the open-redirect guard, and a 409
// ALREADY_SUBSCRIBED read as "you already have Pro" rather than a failure.
// Run from the api suite because the web package has no unit-test runner.
import { afterEach, describe, expect, it, vi } from "vitest";

const apiFetch = vi.fn();
vi.mock("../../../web/src/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

const CHECKOUT = "https://app.klorn.ai/billing?_ptxn=txn_1";

function fakeWindow() {
  const win = {
    location: { origin: "https://app.klorn.ai", href: "https://app.klorn.ai/email/1" },
  };
  (globalThis as { window?: unknown }).window = win;
  return win;
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  apiFetch.mockReset();
});

describe("startProCheckout", () => {
  it("asks for the PRO checkout and navigates to it", async () => {
    const win = fakeWindow();
    apiFetch.mockResolvedValueOnce({ url: CHECKOUT });
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    expect(await startProCheckout()).toBe("navigating");
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/billing/checkout",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ plan: "PRO" }) }),
    );
    expect(win.location.href).toBe(CHECKOUT);
  });

  it("refuses a URL that is neither ours nor a payment provider's", async () => {
    const win = fakeWindow();
    apiFetch.mockResolvedValueOnce({ url: "https://evil.example/pay" });
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    expect(await startProCheckout()).toBe("unsafe");
    expect(win.location.href).toBe("https://app.klorn.ai/email/1");
  });

  it("reads 409 ALREADY_SUBSCRIBED as an existing subscription", async () => {
    fakeWindow();
    apiFetch.mockRejectedValueOnce(
      new Error(`API 409: ${JSON.stringify({ error: "x", code: "ALREADY_SUBSCRIBED" })}`),
    );
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    expect(await startProCheckout()).toBe("alreadySubscribed");
  });

  it("reports any other failure as failed, without navigating", async () => {
    const win = fakeWindow();
    apiFetch.mockRejectedValueOnce(new Error("API 500: {}"));
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    expect(await startProCheckout()).toBe("failed");
    expect(win.location.href).toBe("https://app.klorn.ai/email/1");
  });
});
