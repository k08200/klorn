// Checkout and billing-portal URLs from the API go through one helper
// (packages/web/src/lib/billing-navigation.ts), paid-launch B8. Inside the
// Windows Tauri shell the app is a chrome-less window: the page opens in the
// system browser, and each return to the window is announced so whatever is
// mounted rereads its billing state. Everywhere else it is a same-tab
// navigation, as before. Run from the api suite because the web package has no
// unit-test runner.
import { afterEach, describe, expect, it, vi } from "vitest";

const CHECKOUT = "https://app.klorn.ai/billing?_ptxn=txn_1";
const HERE = "https://app.klorn.ai/today";
const RETURN = "klorn:billing-return";

type Listener = () => void;

function fakeWindow(extra: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const fire = (type: string) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn();
  };
  const win = {
    location: { origin: "https://app.klorn.ai", href: HERE },
    open: vi.fn(),
    addEventListener: (type: string, fn: Listener) => {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: Listener) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent: (event: Event) => {
      fire(event.type);
      return true;
    },
    focus: () => fire("focus"),
    focusListeners: () => listeners.get("focus")?.size ?? 0,
    ...extra,
  };
  (globalThis as { window?: unknown }).window = win;
  return win;
}

function tauriWindow(invoke: (...args: unknown[]) => Promise<unknown>) {
  return fakeWindow({ __TAURI_INTERNALS__: { invoke } });
}

/** Count the return announcements the window makes. */
function countReturns(win: ReturnType<typeof fakeWindow>) {
  const onReturn = vi.fn();
  win.addEventListener(RETURN, onReturn);
  return onReturn;
}

function load() {
  return import("../../../web/src/lib/billing-navigation");
}

afterEach(async () => {
  if ((globalThis as { window?: unknown }).window) {
    // Leave no watch behind for the next test.
    const { watchForReturn } = await load();
    watchForReturn()();
  }
  delete (globalThis as { window?: unknown }).window;
  vi.restoreAllMocks();
});

describe("goToBillingUrl", () => {
  it("navigates this tab on the plain web and watches nothing", async () => {
    const win = fakeWindow();
    const { goToBillingUrl } = await load();
    expect(await goToBillingUrl(CHECKOUT)).toBe("navigating");
    expect(win.location.href).toBe(CHECKOUT);
    expect(win.open).not.toHaveBeenCalled();
    expect(win.focusListeners()).toBe(0);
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
    expect(await goToBillingUrl("javascript:alert(1)")).toBe("unsafe");
    expect(await goToBillingUrl(undefined)).toBe("unsafe");
    expect(await goToBillingUrl("")).toBe("unsafe");
    expect(invoke).not.toHaveBeenCalled();
    expect(win.location.href).toBe(HERE);
    expect(win.focusListeners()).toBe(0);
  });

  it("reports a system browser that did not open, without navigating or watching", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const win = tauriWindow(vi.fn(async () => Promise.reject(new Error("denied"))));
    const { goToBillingUrl } = await load();
    expect(await goToBillingUrl(CHECKOUT)).toBe("failed");
    expect(win.location.href).toBe(HERE);
    expect(win.focusListeners()).toBe(0);
  });

  it("announces a return to the window after a hand-off", async () => {
    const win = tauriWindow(vi.fn(async () => undefined));
    const returns = countReturns(win);
    const { goToBillingUrl } = await load();
    await goToBillingUrl(CHECKOUT);
    expect(returns).not.toHaveBeenCalled();
    win.focus();
    expect(returns).toHaveBeenCalledTimes(1);
  });

  it("keeps one watch however many hand-offs", async () => {
    const win = tauriWindow(vi.fn(async () => undefined));
    const returns = countReturns(win);
    const { goToBillingUrl } = await load();
    await goToBillingUrl(CHECKOUT);
    await goToBillingUrl(CHECKOUT);
    expect(win.focusListeners()).toBe(1);
    win.focus();
    expect(returns).toHaveBeenCalledTimes(1);
  });
});

describe("watchForReturn", () => {
  it("announces every return, but a burst of focus events only once", async () => {
    const win = fakeWindow();
    const returns = countReturns(win);
    const { watchForReturn, RETURN_MIN_GAP_MS } = await load();
    let now = 1_000;
    watchForReturn(() => now);
    win.focus();
    win.focus();
    now += RETURN_MIN_GAP_MS - 1;
    win.focus();
    expect(returns).toHaveBeenCalledTimes(1);
    now += 1;
    win.focus();
    expect(returns).toHaveBeenCalledTimes(2);
  });

  it("stops after the watch window", async () => {
    const win = fakeWindow();
    const returns = countReturns(win);
    const { watchForReturn, RETURN_WATCH_MS } = await load();
    let now = 1_000;
    watchForReturn(() => now);
    now += RETURN_WATCH_MS;
    win.focus();
    expect(returns).toHaveBeenCalledTimes(1);
    now += 1;
    win.focus();
    expect(returns).toHaveBeenCalledTimes(1);
    expect(win.focusListeners()).toBe(0);
  });

  it("can be stopped", async () => {
    const win = fakeWindow();
    const returns = countReturns(win);
    const { watchForReturn } = await load();
    const stop = watchForReturn();
    stop();
    win.focus();
    expect(returns).not.toHaveBeenCalled();
    expect(win.focusListeners()).toBe(0);
  });
});
