"use client";

import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

/** Where Klorn's own title bar takes page controls (apps/desktop-win, bridge.js). */
const SLOT_ID = "klorn-titlebar-slot";

/**
 * Puts its children in the Windows app's title bar, beside the window buttons,
 * and leaves them in place everywhere else. The shell mounts the bar before the
 * page's own scripts, so one look at the first render is enough.
 */
export function TitlebarSlot({ children }: { children: ReactNode }) {
  const [slot] = useState(() =>
    typeof document === "undefined" ? null : document.getElementById(SLOT_ID),
  );
  return slot ? createPortal(children, slot) : children;
}
