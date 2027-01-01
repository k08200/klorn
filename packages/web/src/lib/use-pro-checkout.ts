"use client";

import { useEffect, useState } from "react";
import { useToast } from "../components/toast";
import { useT } from "./i18n";
import { startProCheckout } from "./pro-checkout";

/** How long the button rests after "try again in a few minutes". */
const NOT_READY_MS = 60_000;

interface ProCheckout {
  /** The checkout is being opened, or the button rests: it must be disabled. */
  busy: boolean;
  /** What the button says while `busy`. */
  busyLabel: string;
  start: () => Promise<void>;
}

/**
 * The one "Get Pro" button behaviour (billing page, Settings, the Pro offers,
 * the paywall): open the checkout and say what came of it. An existing
 * subscription is the caller's to show.
 */
export function useProCheckout(onAlreadySubscribed: () => void): ProCheckout {
  const { t } = useT();
  const { toast } = useToast();
  const [state, setState] = useState<"idle" | "starting" | "notReady">("idle");

  // Back from the checkout through the back/forward cache: the page is the
  // one left behind, still "Opening checkout…". Make the button usable again.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setState("idle");
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  useEffect(() => {
    if (state !== "notReady") return;
    const timer = setTimeout(() => setState("idle"), NOT_READY_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const start = async () => {
    if (state !== "idle") return;
    setState("starting");
    const outcome = await startProCheckout();
    if (outcome === "navigating") return;
    setState(outcome === "notReady" ? "notReady" : "idle");
    if (outcome === "alreadySubscribed") {
      toast(t("billing.error.alreadySubscribed"), "info");
      onAlreadySubscribed();
    }
    if (outcome === "external") toast(t("billing.external.checkoutOpened"), "info");
    if (outcome === "notReady") toast(t("billing.checkout.notReady"), "info");
    if (outcome === "unsafe") toast(t("billing.error.unsafeRedirect"), "error");
    if (outcome === "failed") toast(t("subscription.toast.checkoutFailed"), "error");
  };

  return {
    busy: state !== "idle",
    busyLabel: t(state === "notReady" ? "billing.checkout.later" : "proOffer.starting"),
    start,
  };
}
