// The direct "Get Pro" in the in-app Pro moments (paid-launch B1, B3,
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
    apiFetch.mockResolvedValueOnce({ url: CHECKOUT, priceCents: 1999 });
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    expect(await startProCheckout()).toBe("navigating");
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/billing/checkout",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ plan: "PRO", priceCents: 1999 }),
      }),
    );
    expect(win.location.href).toBe(CHECKOUT);
  });

  it("refuses a URL that is neither ours nor a payment provider's", async () => {
    const win = fakeWindow();
    apiFetch.mockResolvedValueOnce({ url: "https://evil.example/pay", priceCents: 1999 });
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

  it("goes to no checkout that does not name the price this page shows", async () => {
    const win = fakeWindow();
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    // An older server names none; a refusal, a fault or an archived price is the same to the buyer.
    apiFetch.mockResolvedValueOnce({ url: CHECKOUT });
    expect(await startProCheckout()).toBe("notReady");
    apiFetch.mockResolvedValueOnce({ url: CHECKOUT, priceCents: 2999 });
    expect(await startProCheckout()).toBe("notReady");
    for (const status of [500, 503]) {
      apiFetch.mockRejectedValueOnce(new Error(`API ${status}: {}`));
      expect(await startProCheckout()).toBe("notReady");
    }
    expect(win.location.href).toBe("https://app.klorn.ai/email/1");
  });

  it("reports no answer at all as failed", async () => {
    fakeWindow();
    apiFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    expect(await startProCheckout()).toBe("failed");
  });
});

// Inside the Windows Tauri shell the checkout opens in the system browser
// (paid-launch B8): this window has no address bar to come back from Paddle.
describe("startProCheckout in the Tauri shell", () => {
  function tauriWindow(invoke: (...args: unknown[]) => Promise<unknown>) {
    const listeners = new Map<string, Set<() => void>>();
    const fire = (type: string) => {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    };
    const win = {
      location: { origin: "https://app.klorn.ai", href: "https://app.klorn.ai/email/1" },
      __TAURI_INTERNALS__: { invoke },
      addEventListener: (type: string, fn: () => void) => {
        listeners.set(type, (listeners.get(type) ?? new Set()).add(fn));
      },
      removeEventListener: (type: string, fn: () => void) => listeners.get(type)?.delete(fn),
      dispatchEvent: (event: Event) => {
        fire(event.type);
        return true;
      },
      focus: () => fire("focus"),
    };
    (globalThis as { window?: unknown }).window = win;
    return win;
  }

  afterEach(async () => {
    const { watchForReturn } = await import("../../../web/src/lib/billing-navigation");
    if ((globalThis as { window?: unknown }).window) watchForReturn()();
  });

  it("hands the checkout to the system browser and announces the return", async () => {
    const invoke = vi.fn(async () => undefined);
    const win = tauriWindow(invoke);
    const returns = vi.fn();
    win.addEventListener("klorn:billing-return", returns);
    apiFetch.mockResolvedValueOnce({ url: CHECKOUT, priceCents: 1999 });
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    expect(await startProCheckout()).toBe("external");
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", { url: CHECKOUT });
    expect(win.location.href).toBe("https://app.klorn.ai/email/1");
    win.focus();
    expect(returns).toHaveBeenCalledTimes(1);
  });

  it("reports a system browser that did not open", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const win = tauriWindow(vi.fn(async () => Promise.reject(new Error("opener denied"))));
    apiFetch.mockResolvedValueOnce({ url: CHECKOUT, priceCents: 1999 });
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    expect(await startProCheckout()).toBe("failed");
    expect(win.location.href).toBe("https://app.klorn.ai/email/1");
    warn.mockRestore();
  });

  it("refuses a missing checkout url without opening anything", async () => {
    const invoke = vi.fn(async () => undefined);
    tauriWindow(invoke);
    apiFetch.mockResolvedValueOnce({ priceCents: 1999 });
    const { startProCheckout } = await import("../../../web/src/lib/pro-checkout");
    expect(await startProCheckout()).toBe("unsafe");
    expect(invoke).not.toHaveBeenCalled();
  });
});
