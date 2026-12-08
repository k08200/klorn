import { apiFetch } from "./api";
import { isSafeBillingRedirect } from "./billing-redirect";
import { openExternal, shellKind } from "./native/shell";

/**
 * Open the payment provider's customer portal (Paddle, or Stripe for a legacy
 * customer): update the payment method, download invoices, resume a paused
 * subscription. Shared by "Manage subscription" and "Update payment method" on
 * /billing and in Settings.
 *
 * The URL comes from an API response, so it is never trusted blindly. Inside
 * the Windows Tauri shell the app is a chrome-less window with no address bar:
 * navigating it to the portal stranded the user there, so the portal opens in
 * the system browser instead. Everywhere else it is a same-tab navigation, as
 * before (the Capacitor app never shows these buttons — App Store 3.1.1).
 */
export type PortalOutcome =
  /** This tab is navigating to the portal. */
  | "navigating"
  /** The system browser has the portal; this window stays where it is. */
  | "external"
  | "unsafe"
  | "failed";

export async function openBillingPortal(): Promise<PortalOutcome> {
  let url: string | undefined;
  try {
    ({ url } = await apiFetch<{ url: string }>("/api/billing/portal", {
      method: "POST",
      body: JSON.stringify({}),
    }));
  } catch {
    // The caller shows "Could not open billing portal" — the handling the
    // buttons had before this was shared.
    return "failed";
  }
  if (!url || !isSafeBillingRedirect(url, window.location.origin)) return "unsafe";
  if (shellKind() === "tauri") {
    try {
      await openExternal(url);
      return "external";
    } catch (err) {
      // biome-ignore lint/suspicious/noConsole: the toast says "could not open"; keep the cause
      console.warn("[billing] system browser did not open the portal", err);
      return "failed";
    }
  }
  window.location.href = url;
  return "navigating";
}
