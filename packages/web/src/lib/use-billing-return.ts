import { useEffect, useRef } from "react";
import { BILLING_RETURN_EVENT } from "./billing-navigation";

/**
 * Run `onReturn` when the user comes back to this window from a checkout or
 * billing portal the system browser had (Windows Tauri shell, B8). Only while
 * the calling component is mounted, and always with its latest callback.
 */
export function useBillingReturn(onReturn: () => void): void {
  const latest = useRef(onReturn);
  useEffect(() => {
    latest.current = onReturn;
  });
  useEffect(() => {
    const handler = () => latest.current();
    window.addEventListener(BILLING_RETURN_EVENT, handler);
    return () => window.removeEventListener(BILLING_RETURN_EVENT, handler);
  }, []);
}
