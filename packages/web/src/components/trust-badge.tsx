/**
 * Trust Score visualization primitives.
 *
 * ContactTrustScore is computed server-side from commitment outcomes
 * (see packages/api/src/trust-score.ts). The DB has carried this signal
 * for weeks, but until now nothing rendered it on the inbox surface.
 *
 * Two surfaces:
 *   <TrustDot />   — colored dot for dense lists (inbox row)
 *   <TrustBadgeChip /> — dot + label for detail headers / contact cards
 *
 * Both render nothing when badge === "unknown" so the inbox doesn't
 * accumulate grey dots next to every first-time sender.
 *
 * Wire shapes come from @klorn/contract (the server's TrustWire); the local
 * TrustScoreData name is kept as an alias so existing importers are unchanged.
 */

import type { TrustBadge, TrustWire } from "@klorn/contract";
import { useT } from "../lib/i18n";

export type { TrustBadge } from "@klorn/contract";
export type TrustScoreData = TrustWire;

interface BadgeStyle {
  /** Locale key of the badge's name. */
  labelKey: string;
  chip: string;
  dot: string;
}

const BADGE_META: Record<TrustBadge, BadgeStyle> = {
  reliable: {
    labelKey: "trust.reliable",
    chip: "text-emerald-400 bg-emerald-400/10 border-emerald-400/20",
    dot: "bg-emerald-400",
  },
  mostly_reliable: {
    labelKey: "trust.mostlyReliable",
    chip: "text-amber-400 bg-amber-400/10 border-amber-400/20",
    dot: "bg-amber-400",
  },
  unreliable: {
    labelKey: "trust.unreliable",
    chip: "text-state-danger-ink bg-red-400/10 border-red-400/20",
    dot: "bg-red-400",
  },
  unknown: {
    labelKey: "trust.unknown",
    chip: "text-ink-dim bg-surface-hover border-line",
    dot: "bg-slate-400",
  },
};

interface TrustDotProps {
  trust: TrustScoreData | null | undefined;
}

/**
 * Tiny colored dot. Use for dense lists where a chip would be too loud.
 * Renders null when badge is unknown — we treat "no signal" as no UI.
 */
export function TrustDot({ trust }: TrustDotProps) {
  const { t } = useT();
  if (!trust || trust.badge === "unknown") return null;
  const meta = BADGE_META[trust.badge];
  const badge = t(meta.labelKey);
  return (
    <span
      role="img"
      title={`${badge} — ${trust.label}`}
      aria-label={t("trust.dotLabel", { badge, detail: trust.label })}
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${meta.dot}`}
    />
  );
}

interface TrustBadgeChipProps {
  trust: TrustScoreData | null | undefined;
  /** When true, still renders an "Unknown" chip. Defaults to false. */
  showUnknown?: boolean;
}

/**
 * Dot + label chip. Use in detail headers, contact cards, anywhere
 * you have space to spell out what the badge means.
 */
export function TrustBadgeChip({ trust, showUnknown = false }: TrustBadgeChipProps) {
  const { t } = useT();
  if (!trust) return null;
  if (trust.badge === "unknown" && !showUnknown) return null;
  const meta = BADGE_META[trust.badge];
  return (
    <span
      title={trust.label}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-role-caption font-medium ${meta.chip}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
      {t(meta.labelKey)}
    </span>
  );
}
