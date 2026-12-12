"use client";

import { useId } from "react";

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Accessible name. Rendered as a visible label when `label` is a string. */
  label: string;
  /** Hide the visible label but keep the accessible name (aria-label). */
  hideLabel?: boolean;
  /** Id of an element that describes the switch (aria-describedby). */
  describedBy?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Accessible toggle. Settings hand-rolls 3 identical toggles today; this is
 * the shared primitive. `role="switch"` + `aria-checked`, keyboard-operable
 * (native <button>, so Space/Enter work), ≥44px hit area (WCAG 2.5.8), thumb
 * and track accent from the --color-accent token.
 *
 * Theme tokens only, so it reads in light and dark: the label is `ink`; the
 * off track is `ink-dim` (≥3:1 against the panel and against the thumb in
 * both themes, WCAG 1.4.11); focus is the shared `focus-ring`.
 */
export default function Switch({
  checked,
  onChange,
  label,
  hideLabel = false,
  describedBy,
  disabled = false,
  className = "",
}: SwitchProps) {
  const id = useId();
  const labelId = `${id}-label`;

  const toggle = () => {
    if (disabled) return;
    onChange(!checked);
  };

  return (
    <div className={`inline-flex items-center gap-3 ${className}`}>
      {!hideLabel && (
        <span id={labelId} className="text-sm font-medium text-ink">
          {label}
        </span>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={hideLabel ? label : undefined}
        aria-labelledby={hideLabel ? undefined : labelId}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={toggle}
        className={`focus-ring relative inline-flex min-h-11 min-w-14 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
          checked ? "bg-accent" : "bg-ink-dim"
        }`}
      >
        <span
          aria-hidden="true"
          className={`absolute left-1 h-6 w-6 rounded-full bg-surface-panel transition-transform ${
            checked ? "translate-x-6" : ""
          }`}
        />
      </button>
    </div>
  );
}
