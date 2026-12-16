"use client";

import { useT } from "../../lib/i18n";
import { needsYouBadgeText } from "../../lib/shell-v3";

/**
 * The app's one number badge (shell-ia.md §8.2): needsYouCount, on Today in
 * the nav, the rail and the phone tab. Nothing at zero or while unknown. The
 * number is spoken as "4 need you" so a screen reader hears what it counts.
 */
export function NeedsYouBadge({
  count,
  placement = "inline",
}: {
  count: number | null | undefined;
  /** `inline`: after the label (sidebar). `corner`: over an icon (rail, tab bar). */
  placement?: "inline" | "corner";
}) {
  const { t } = useT();
  const text = needsYouBadgeText(count);
  if (!text) return null;
  const spoken = t("shellV3.needsYou.badge", { count: text });
  return (
    <span
      data-testid="needs-you-badge"
      className={
        placement === "corner"
          ? "absolute -top-1 left-1/2 ml-1.5 min-w-4 rounded-full bg-accent-solid px-1 text-center text-role-caption font-semibold leading-4 tabular-nums text-accent-solid-ink"
          : "ml-auto rounded-chip bg-accent-solid px-1.5 py-0.5 text-role-caption font-semibold leading-none tabular-nums text-accent-solid-ink"
      }
    >
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{spoken}</span>
    </span>
  );
}
