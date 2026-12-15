"use client";

/**
 * Checkbox (Design System v3, platform-design-system.md §3.8) — multi-select
 * in lists and opt-ins in settings. States: unchecked, checked, mixed
 * (`indeterminate`, a select-all over a partial selection), disabled,
 * focus-visible.
 *
 * A native <input type="checkbox">, so the role, the checked / mixed state,
 * Space to toggle, forced-colors rendering and form behaviour are the
 * browser's. `indeterminate` is a DOM property (no attribute exists), set
 * from an effect; assistive tech then reports "mixed". The box is 16px,
 * drawn in the selected-strong accent; the whole row is the hit area — at
 * least 24px in compact, 32px by default and 44px on a coarse pointer
 * (`min-h-hit-sm`, the density tokens). Without a visible `label`, pass
 * `aria-label` (a row's checkbox: "Select <subject>").
 */

import { type ChangeEvent, type InputHTMLAttributes, useEffect, useId, useRef } from "react";

export interface CheckboxProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "onChange" | "checked"> {
  checked: boolean;
  onCheckedChange: (checked: boolean, event: ChangeEvent<HTMLInputElement>) => void;
  /** Mixed state: some, not all, of what this checkbox stands for is selected. */
  indeterminate?: boolean;
  /** Visible label. Omit only with an aria-label. */
  label?: string;
  /** Secondary line under the label, read as the description. */
  description?: string;
  className?: string;
}

export function Checkbox({
  checked,
  onCheckedChange,
  indeterminate = false,
  label,
  description,
  disabled,
  className = "",
  id: idProp,
  ...rest
}: CheckboxProps) {
  const fallbackId = useId();
  const id = idProp ?? fallbackId;
  const descriptionId = `${id}-description`;
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = indeterminate && !checked;
  }, [indeterminate, checked]);

  return (
    <label
      htmlFor={id}
      className={`inline-flex min-h-hit-sm min-w-hit-sm cursor-pointer items-center gap-2 has-disabled:cursor-not-allowed has-disabled:opacity-50 ${className}`}
    >
      <input
        {...rest}
        ref={inputRef}
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-describedby={description ? descriptionId : rest["aria-describedby"]}
        onChange={(event) => onCheckedChange(event.target.checked, event)}
        className="focus-ring size-4 shrink-0 cursor-[inherit] accent-selected-strong"
      />
      {(label || description) && (
        <span className="flex min-w-0 flex-col">
          {label && <span className="text-role-body text-ink">{label}</span>}
          {description && (
            <span id={descriptionId} className="text-role-meta text-ink-3">
              {description}
            </span>
          )}
        </span>
      )}
    </label>
  );
}

export default Checkbox;
