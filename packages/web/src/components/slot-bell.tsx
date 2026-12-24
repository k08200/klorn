"use client";

import type { ComponentProps } from "react";
import { RAIL_UP_QUERY, SHELL_WIDE_QUERY } from "../lib/shell-breakpoints";
import { useMediaQuery } from "../lib/use-media-query";
import NotificationBell from "./notification-bell";

/**
 * The notification bell of the rail or the sidebar, mounted only while that
 * one shows. CSS hides the other, but a hidden bell still opens its own
 * socket, loads the list and repeats every "mail changed" event, so each extra
 * copy made the open page load everything again. (The phone header gates its
 * own bell the same way, and keeps it in the full-screen reader:
 * phone-header-actions.tsx.) Until then an empty box of
 * the bell's size holds its place.
 */
export default function SlotBell({
  slot,
  ...bell
}: { slot: "rail" | "sidebar" } & ComponentProps<typeof NotificationBell>) {
  const railUp = useMediaQuery(RAIL_UP_QUERY);
  const wide = useMediaQuery(SHELL_WIDE_QUERY);
  const shown = slot === "sidebar" ? wide : railUp && !wide;
  if (!shown) return <div aria-hidden="true" className={bell.touch ? "size-11" : "size-9"} />;
  return <NotificationBell {...bell} />;
}
