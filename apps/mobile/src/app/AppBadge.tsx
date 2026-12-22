/**
 * Keeps the app-icon number (platform/app-badge.ts) in step with the tab
 * badges: the sum of layout/nav-items.ts tabCounts, from the same queries, so
 * the two never disagree — needs-you under shell v3 (shell-ia.md §8.2: the
 * phone icon badge is needsYouCount), else PUSH mail + approvals waiting.
 * Mounted while signed in; signing out clears it. Renders nothing.
 */
import { useEffect } from "react";
import { useLaneCounts, useMe, useNeedsYouCount, usePendingApprovals } from "../api/queries";
import { useI18n } from "../i18n/I18nProvider";
import { tabCounts } from "../layout/nav-items";
import { clearAppBadge, setAppBadge } from "../platform/app-badge";

export function AppBadge() {
  const { locale } = useI18n();
  const me = useMe().data;
  const shellV3 = me?.shellV3 === true;
  const needsYou = useNeedsYouCount(shellV3, locale);
  const counts = useLaneCounts().data;
  const approvals = usePendingApprovals().data;
  // Unknown until every query the count needs has answered: keep whatever the icon shows.
  const known =
    me !== undefined && (shellV3 ? needsYou.data !== undefined : Boolean(counts && approvals));
  const count = known
    ? tabCounts({
        shellV3,
        needsYou: needsYou.data ?? null,
        push: counts?.counts.PUSH.total ?? 0,
        approvals: approvals?.length ?? 0,
      }).reduce((sum, c) => sum + c.count, 0)
    : null;
  useEffect(() => {
    if (count !== null) void setAppBadge(count);
  }, [count]);
  useEffect(() => () => void clearAppBadge(), []);
  return null;
}
