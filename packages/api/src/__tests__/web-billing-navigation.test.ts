// Checkout and billing-portal URLs from the API go through one helper
// (packages/web/src/lib/billing-navigation.ts), paid-launch B8. Inside the
// Windows Tauri shell the app is a chrome-less window: a Paddle checkout or
// portal opened there stranded the user with no address bar, so the page opens
// in the system browser and this window refreshes when the user comes back.
// Everywhere else it is a same-tab navigation, as before. Run from the api
// suite because the web package has no unit-test runner.
import { afterEach, describe, expect, it, vi } from "vitest";

const CHECKOUT = "https://app.klorn.ai/billing?_ptxn=txn_1";
const HERE = "https://app.klorn.ai/today";

type Listener = () => void;

function fakeWindow(extra: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const win = {
    location: { origin: "https://app.klorn.ai", href: HERE },
    open: vi.fn(),
    addEventListener: vi.fn((type: string, fn: Listener) => {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(fn);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, fn: Listener) => {
      listeners.get(type)?.delete(fn);
    }),
    focus: () => {
      for (const fn of [...(listeners.get("focus") ?? [])]) fn();
    },
    focusListeners: () => listeners.get("focus")?.size ?? 0,
    ...extra,
  };
  (globalThis as { window?: unknown }).window = win;
  return win;
}

function tauriWindow(invoke: (...args: unknown[]) => Promise<unknown>) {
  return fakeWindow({ __TAURI_INTERNALS__: { invoke } });
}

function load() {
  return import("../../../web/src/lib/billing-navigation");
}

afterEach(async () => {
  const { refreshOnReturn } = await load();
  // Leave no watch behind for the next test.
  if ((globalThis as { window?: unknown }).window) refreshOnReturn(() => {})();
  delete (globalThis as { window?: unknown }).window;
  vi.restoreAllMocks();
});

describe("goToBillingUrl", () => {
  it("navigates this tab on the plain web", async () => {
    const win = fakeWindow();
    const { goToBillingUrl } = await load();
    expect(await goToBillingUrl(CHECKOUT)).toBe("navigating");
    expect(win.location.href).toBe(CHECKOUT);
    expect(win.open).not.toHaveBeenCalled();
  });

  it("opens the system browser inside the Tauri shell and leaves the window where it is", async () => {
    const invoke = vi.fn(async () => undefined);
    const win = tauriWindow(invoke);
    const { goToBillingUrl } = await load();
    expect(await goToBillingUrl(CHECKOUT)).toBe("external");
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", { url: CHECKOUT });
    expect(win.location.href).toBe(HERE);
  });

  it("refuses a url that is not ours or a payment provider's, in either shell", async () => {
    const invoke = vi.fn(async () => undefined);
    const win = tauriWindow(invoke);
    const { goToBillingUrl } = await load();
    expect(await goToBillingUrl("https://evil.example/pay")).toBe("unsafe");
    expect(await goToBillingUrl(undefined)).toBe("unsafe");
    expect(invoke).not.toHaveBeenCalled();
    expect(win.location.href).toBe(HERE);
  });

  it("reports a system browser that did not open, without navigating the window", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const win = tauriWindow(vi.fn(async () => Promise.reject(new Error("denied"))));
    const onReturn = vi.fn();
    const { goToBillingUrl } = await load();
    expect(await goToBillingUrl(CHECKOUT, { onReturn })).toBe("failed");
    expect(win.location.href).toBe(HERE);
    expect(win.focusListeners()).toBe(0);
  });

  it("refreshes each time the window regains focus after a hand-off", async () => {
    const win = tauriWindow(vi.fn(async () => undefined));
    const onReturn = vi.fn();
    const { goToBillingUrl } = await load();
    await goToBillingUrl(CHECKOUT, { onReturn });
    expect(onReturn).not.toHaveBeenCalled();
    win.focus();
    win.focus();
    expect(onReturn).toHaveBeenCalledTimes(2);
  });

  it("does not watch focus on the plain web, where the tab itself navigates", async () => {
    const win = fakeWindow();
    const { goToBillingUrl } = await load();
    await goToBillingUrl(CHECKOUT, { onReturn: vi.fn() });
    expect(win.focusListeners()).toBe(0);
  });
});

describe("refreshOnReturn", () => {
  it("stops after the return window", async () => {
    const win = fakeWindow();
    const { refreshOnReturn, RETURN_REFRESH_WINDOW_MS } = await load();
    let now = 1_000;
    const onReturn = vi.fn();
    refreshOnReturn(onReturn, () => now);
    now += RETURN_REFRESH_WINDOW_MS;
    win.focus();
    expect(onReturn).toHaveBeenCalledTimes(1);
    now += 1;
    win.focus();
    expect(onReturn).toHaveBeenCalledTimes(1);
    expect(win.focusListeners()).toBe(0);
  });

  it("keeps one watch: a newer hand-off replaces the older one", async () => {
    const win = fakeWindow();
    const { refreshOnReturn } = await load();
    const first = vi.fn();
    const second = vi.fn();
    refreshOnReturn(first);
    refreshOnReturn(second);
    win.focus();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(win.focusListeners()).toBe(1);
  });

  it("can be stopped by the caller", async () => {
    const win = fakeWindow();
    const { refreshOnReturn } = await load();
    const onReturn = vi.fn();
    const stop = refreshOnReturn(onReturn);
    stop();
    win.focus();
    expect(onReturn).not.toHaveBeenCalled();
    expect(win.focusListeners()).toBe(0);
  });
});
