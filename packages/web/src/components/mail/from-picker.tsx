"use client";

/**
 * The From picker (MAIL_V3, mail.md MD-5 / §7.4): which connected account a
 * new mail is sent from — every linked inbox by the name the rest of the app
 * uses for it (its label, MD-4), with the address. An account that needs
 * reconnecting stays listed but cannot be picked, and says why. A native
 * <select>: the platform's own keyboard, screen reader and touch handling.
 * With one account there is nothing to choose and it renders as plain text.
 */

import { useId } from "react";
import { useT } from "../../lib/i18n";
import type { FromOption } from "./mail-v3-model";

interface FromPickerProps {
  options: readonly FromOption[];
  /** What to say when there is none. */
  none?: string;
  value: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
}

export function FromPicker({
  options,
  none,
  value,
  onChange,
  disabled,
  className = "",
}: FromPickerProps) {
  const { t } = useT();
  const id = useId();
  const describe = (option: FromOption) => {
    const base =
      option.email && option.email !== option.label
        ? `${option.label} <${option.email}>`
        : option.label;
    return option.disabled ? `${base} — ${t("mailV3.from.reconnect")}` : base;
  };
  if (options.length <= 1) {
    const only = options[0];
    return (
      <p className={`m-0 flex items-center gap-2 text-role-body text-ink-2 ${className}`}>
        <span className="text-ink-3">{t("mailV3.from.label")}</span>
        <span className={only ? "truncate" : ""}>
          {only ? describe(only) : (none ?? t("mailV3.from.none"))}
        </span>
      </p>
    );
  }
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <label htmlFor={id} className="shrink-0 text-role-body text-ink-3">
        {t("mailV3.from.label")}
      </label>
      <select
        id={id}
        data-testid="from-picker"
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="focus-ring h-control min-w-0 flex-1 truncate rounded-control border border-hairline-control bg-surface-panel px-2 text-role-body text-ink pointer-coarse:min-h-11 pointer-coarse:text-field disabled:opacity-60"
      >
        {value === null && <option value="">{t("mailV3.from.none")}</option>}
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {describe(option)}
          </option>
        ))}
      </select>
    </div>
  );
}

export default FromPicker;
