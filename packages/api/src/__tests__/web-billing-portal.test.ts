// "Manage subscription" / "Update payment method" open the provider portal
// (packages/web/src/lib/billing-portal.ts). Inside the Windows Tauri shell the
// app is a chrome-less window: navigating it to the Paddle portal leaves the
// user with no address bar and no way back. There the portal opens in the
// system browser through the shell's openExternal; everywhere else it is a
// same-tab navigation as before. Run from the api suite because the web
// package has no unit-test runner.
import { afterEach, describe, expect, it, vi } from "vitest";

const apiFetch = vi.fn();
vi.mock("../../../web/src/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

const PORTAL = "https://customer-portal.paddle.com/cpl_1";

function fakeWindow(extra: Record<string, unknown> = {}) {
  const win = {
    location: { origin: "https://app.klorn.ai", href: "https://app.klorn.ai/billing" },
    open: vi.fn(),
    ...extra,
  };
  (globalThis as { window?: unknown }).window = win;
  return win;
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  apiFetch.mockReset();
});

describe("openBillingPortal", () => {
  it("navigates the tab to the portal on the plain web", async () => {
    const win = fakeWindow();
    apiFetch.mockResolvedValueOnce({ url: PORTAL });
    const { openBillingPortal } = await import("../../../web/src/lib/billing-portal");
    expect(await openBillingPortal()).toBe("navigating");
    expect(win.location.href).toBe(PORTAL);
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/billing/portal",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("opens the system browser inside the Tauri shell and leaves the app window alone", async () => {
    const invoke = vi.fn(async () => undefined);
    const win = fakeWindow({ __TAURI_INTERNALS__: { invoke } });
    apiFetch.mockResolvedValueOnce({ url: PORTAL });
    const { openBillingPortal } = await import("../../../web/src/lib/billing-portal");
    expect(await openBillingPortal()).toBe("external");
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", { url: PORTAL });
    expect(win.location.href).toBe("https://app.klorn.ai/billing");
  });

  it("refuses a portal url that is not ours or a payment provider's", async () => {
    const win = fakeWindow();
    apiFetch.mockResolvedValueOnce({ url: "https://evil.example/portal" });
    const { openBillingPortal } = await import("../../../web/src/lib/billing-portal");
    expect(await openBillingPortal()).toBe("unsafe");
    expect(win.location.href).toBe("https://app.klorn.ai/billing");
  });

  it("reports a failed portal request", async () => {
    fakeWindow();
    apiFetch.mockRejectedValueOnce(new Error("API 400: No billing account"));
    const { openBillingPortal } = await import("../../../web/src/lib/billing-portal");
    expect(await openBillingPortal()).toBe("failed");
  });

  it("reports a shell that could not open the browser", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("opener denied");
    });
    fakeWindow({ __TAURI_INTERNALS__: { invoke } });
    apiFetch.mockResolvedValueOnce({ url: PORTAL });
    const { openBillingPortal } = await import("../../../web/src/lib/billing-portal");
    expect(await openBillingPortal()).toBe("failed");
  });
});

describe("openBillingPortal return refresh", () => {
  it("refreshes when the Tauri window regains focus after the portal opened", async () => {
    const listeners = new Set<() => void>();
    const invoke = vi.fn(async () => undefined);
    fakeWindow({
      __TAURI_INTERNALS__: { invoke },
      addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn),
    });
    apiFetch.mockResolvedValueOnce({ url: PORTAL });
    const onReturn = vi.fn();
    const { openBillingPortal } = await import("../../../web/src/lib/billing-portal");
    expect(await openBillingPortal({ onReturn })).toBe("external");
    for (const fn of [...listeners]) fn();
    expect(onReturn).toHaveBeenCalledTimes(1);
  });
});
