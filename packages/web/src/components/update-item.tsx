"use client";

import { useEffect, useState } from "react";
import { isNewer, servedBuild } from "../lib/app-update";
import { useT } from "../lib/i18n";
import { afterWrites, writesInFlight } from "../lib/writes-in-flight";
import { refreshTo } from "./use-app-update";
import { askWindowsUpdate } from "./windows-update-line";

type State = "idle" | "checking" | "latest" | "typed" | "writing" | "failed";

/**
 * "Update" in the account menu: one press loads the newest Klorn at once.
 * Text that is not sent yet is named first; the next press updates anyway. A
 * request without an answer is never cut off: then it only says that it waits.
 */
export function UpdateItem({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const [state, setState] = useState<State>("idle");

  useEffect(() => (state === "writing" ? afterWrites(() => setState("idle")) : undefined), [state]);

  const press = async () => {
    const warned = state === "typed";
    if (writesInFlight()) return setState("writing");
    setState("checking");
    const build = await servedBuild();
    if (build === "") return setState("failed");
    if (writesInFlight()) return setState("writing");
    if (isNewer(build)) {
      const unsent = window.klornPageGuard?.unsent() ?? false;
      return !warned && unsent ? setState("typed") : refreshTo(build);
    }
    try {
      if (await askWindowsUpdate()) return onClose();
    } catch (err) {
      console.warn("[WINDOWS-UPDATE] check failed:", err);
      return setState("failed");
    }
    setState("latest");
  };

  return (
    <>
      <button
        type="button"
        // Not `disabled`: that would drop the keyboard focus out of the menu.
        aria-disabled={state === "checking" || undefined}
        onClick={() => {
          if (state !== "checking") void press();
        }}
        className="ph-menu-item focus-ring"
      >
        {t("appUpdate.action")}
      </button>
      <p role="status" className="ph-menu-note" hidden={state === "idle"}>
        {state !== "idle" && t(state === "writing" ? "write.waiting" : `appUpdate.${state}`)}
      </p>
    </>
  );
}
