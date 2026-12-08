import { apiFetch } from "./api";
import { type BillingNavigation, goToBillingUrl } from "./billing-navigation";

/**
 * Open the payment provider's customer portal (Paddle, or Stripe for a legacy
 * customer): update the payment method, download invoices, resume a paused
 * subscription. Shared by "Manage subscription" and "Update payment method" on
 * /billing and in Settings.
 *
 * The URL comes from an API response and goes through goToBillingUrl. Inside
 * the Windows Tauri shell the app is a chrome-less window with no address bar:
 * navigating it to the portal stranded the user there, so the portal opens in
 * the system browser instead. Everywhere else it is a same-tab navigation, as
 * before (the Capacitor app never shows these buttons — App Store 3.1.1).
 */
export type PortalOutcome = BillingNavigation;

export async function openBillingPortal(
  opts: { onReturn?: () => void } = {},
): Promise<PortalOutcome> {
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
  return goToBillingUrl(url, opts);
}
