"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  isNewer,
  mayRefreshAlone,
  refreshCosts,
  servedBuild,
  watchWindow,
} from "../lib/app-update";
import { keptUnsent } from "../lib/unsent-words";
import { writesInFlight } from "../lib/writes-in-flight";
import { currentHeldSend } from "./mail/held-send-store";

const LOOK_MS = 30_000;
const HOUR_MS = 60 * 60 * 1000;
/** The build this window already refreshed for: a stale answer must not refresh it in a loop. */
const REFRESHED_FOR_KEY = "klorn.refreshedFor";

function refreshedFor(): string | null {
  try {
    return sessionStorage.getItem(REFRESHED_FOR_KEY);
  } catch {
    return null;
  }
}

/** A mail that can still be taken back: the offer goes with the page. */
function sendHeld(): boolean {
  const held = currentHeldSend();
  return held !== null && Date.parse(held.sendAt) > Date.now();
}

/** A waiting worker takes over; the pages load their own code from the network either way. */
async function letWorkerIn() {
  const reg = await navigator.serviceWorker?.getRegistration("/");
  reg?.waiting?.postMessage({ type: "SKIP_WAITING" });
}

/** Loads the page of `build`. What is typed on this one is gone: the caller has asked. */
export function refreshTo(build: string | null): void {
  try {
    if (build) sessionStorage.setItem(REFRESHED_FOR_KEY, build);
  } catch {
    // Storage is blocked: the refresh itself still works.
  }
  void letWorkerIn()
    .catch(() => {})
    .finally(() => window.location.reload());
}

/**
 * Notices that the site serves a newer version than this window shows, and
 * refreshes the window when that costs nobody anything (lib/app-update.ts).
 * `served` is the newer build while it waits for the person, else null;
 * `unsent` says whether a refresh would lose something they wrote.
 */
export function useAppUpdate() {
  const queryClient = useQueryClient();
  const [served, setServed] = useState<string | null>(null);
  const watchRef = useRef<ReturnType<typeof watchWindow> | null>(null);

  useEffect(() => {
    let stopped = false;
    const look = async () => {
      const build = await servedBuild();
      if (stopped) return;
      if (isNewer(build)) setServed(build);
      // This window is up to date: a worker that still waits may take over.
      else if (build) void letWorkerIn().catch(() => {});
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void look();
    };
    void look();
    const timer = setInterval(() => void look(), HOUR_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // From the first moment, not from the update on: what was typed before counts too.
  useEffect(() => {
    const watch = watchWindow(() => queryClient.isMutating() > 0 || writesInFlight() || sendHeld());
    watchRef.current = watch;
    // For the reload after a file that cannot be loaded (lib/missing-files.ts).
    window.klornPageGuard = {
      keep: () => refreshCosts(watch.state()) || keptUnsent(),
      unsent: () => watch.unsent() || keptUnsent(),
    };
    return () => {
      watch.stop();
      window.klornPageGuard = undefined;
    };
  }, [queryClient]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (!served || refreshedFor() === served) return;
      const now = watchRef.current?.state();
      if (navigator.onLine && now && mayRefreshAlone(now) && !keptUnsent()) refreshTo(served);
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [served]);

  return {
    served,
    unsent: () => window.klornPageGuard?.unsent() ?? false,
    refresh: () => refreshTo(served),
  };
}
