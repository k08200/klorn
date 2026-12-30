"use client";

import { useEffect } from "react";

const HOUR_MS = 60 * 60 * 1000;

/**
 * Registers the service worker and lets it look for a new version every hour
 * and whenever the window comes to the front: an open window (the desktop and
 * phone shells above all) is rarely reloaded by hand. What happens when there
 * is one is use-app-update.ts.
 */
export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let cancelled = false;
    let interval: ReturnType<typeof setInterval> | undefined;

    const update = (reg?: ServiceWorkerRegistration) => {
      // Offline, or the site is down: the next look finds it.
      reg?.update().catch(() => {});
    };

    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        if (cancelled) return;
        update(reg);
        interval = setInterval(() => update(reg), HOUR_MS);
      })
      .catch(() => {
        // SW registration failed — not critical
      });

    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      navigator.serviceWorker.getRegistration("/").then(update);
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      if (interval) clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return null;
}
