/**
 * Keeps the app-icon number (platform/app-badge.ts) in step with the tab
 * badges: PUSH mail + approvals waiting, from the same queries, so the two
 * never disagree. Mounted while signed in; signing out clears it. Renders
 * nothing.
 */
import { useEffect } from "react";
import { useLaneCounts, usePendingApprovals } from "../api/queries";
import { appBadgeCount, clearAppBadge, setAppBadge } from "../platform/app-badge";

export function AppBadge() {
  const counts = useLaneCounts().data;
  const approvals = usePendingApprovals().data;
  // Unknown until both have answered: keep whatever the icon shows.
  const count =
    counts && approvals ? appBadgeCount(counts.counts.PUSH.total, approvals.length) : null;
  useEffect(() => {
    if (count !== null) void setAppBadge(count);
  }, [count]);
  useEffect(() => () => void clearAppBadge(), []);
  return null;
}
