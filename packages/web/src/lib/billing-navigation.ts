import { isSafeBillingRedirect } from "./billing-redirect";
import { openExternal, shellKind } from "./native/shell";

/**
 * Follow a checkout or billing-portal URL that came from an API response
 * (paid-launch B8). Every personal and team checkout and portal goes through
 * here.
 *
 * The URL is never trusted blindly: anything that is not this origin or a
 * payment provider is refused. Inside the Windows Tauri shell the app is a
 * chrome-less window with no address bar and no back button, so billing pages
 * open in the system browser instead and this window stays where it is. The
 * checkout's /billing?_ptxn=… page survives a sign-in there because AuthGuard
 * keeps the query in `next=`. Everywhere else it is a same-tab navigation, as
 * before (the Capacitor app never shows these buttons — App Store 3.1.1).
 *
 * After a hand-off this window announces each return (focus) with
 * BILLING_RETURN_EVENT; whatever is mounted then rereads its billing state
 * (useBillingReturn). Nothing is held for a component that is gone.
 */
export type BillingNavigation =
  /** This tab is navigating to the URL. */
  | "navigating"
  /** The system browser has the page; this window stays where it is. */
  | "external"
  | "unsafe"
  | "failed";

export const BILLING_RETURN_EVENT = "klorn:billing-return";

/**
 * How long after a hand-off a return to this window is announced. Every
 * return counts, not just the first: someone who glances back before paying
 * still sees the result when they come back after.
 */
export const RETURN_WATCH_MS = 30 * 60_000;

/** Returns closer together than this are one return (alt-tab bursts). */
export const RETURN_MIN_GAP_MS = 5_000;

let stopWatching: (() => void) | null = null;

/** Announce returns to this window for RETURN_WATCH_MS, at most once per
 *  RETURN_MIN_GAP_MS. One watch at a time: a newer hand-off replaces it. */
export function watchForReturn(now: () => number = Date.now): () => void {
  stopWatching?.();
  const until = now() + RETURN_WATCH_MS;
  let lastAnnounced = Number.NEGATIVE_INFINITY;
  const onFocus = () => {
    const at = now();
    if (at > until) {
      stop();
      return;
    }
    if (at - lastAnnounced < RETURN_MIN_GAP_MS) return;
    lastAnnounced = at;
    window.dispatchEvent(new Event(BILLING_RETURN_EVENT));
  };
  const stop = () => {
    window.removeEventListener("focus", onFocus);
    if (stopWatching === stop) stopWatching = null;
  };
  window.addEventListener("focus", onFocus);
  stopWatching = stop;
  return stop;
}

export async function goToBillingUrl(url: string | undefined): Promise<BillingNavigation> {
  if (!url || !isSafeBillingRedirect(url, window.location.origin)) return "unsafe";
  if (shellKind() !== "tauri") {
    window.location.href = url;
    return "navigating";
  }
  try {
    await openExternal(url);
  } catch (err) {
    // biome-ignore lint/suspicious/noConsole: the caller says "could not open"; keep the cause
    console.warn("[billing] system browser did not open the billing page", err);
    return "failed";
  }
  watchForReturn();
  return "external";
}
