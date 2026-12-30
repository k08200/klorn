"use client";

import { useT } from "../../lib/i18n";

/** The addresses a reply may go to when Klorn cannot tell which: each in full, none taken before the user picks. */
export function AddressChoice({
  choices,
  value,
  onPick,
  disabled,
}: {
  choices: readonly string[];
  value: string;
  onPick: (address: string) => void;
  disabled?: boolean;
}) {
  const { t } = useT();
  return (
    <fieldset
      data-testid="reply-address-choice"
      disabled={disabled}
      className="m-0 mb-3 min-w-0 border-0 p-0"
    >
      <legend className="mb-2 p-0 text-role-caption text-ink">
        {t("emailDetail.replyDraft.form.choose")}
      </legend>
      <div className="flex flex-wrap gap-2">
        {choices.map((address) => (
          <button
            key={address}
            type="button"
            aria-pressed={value === address}
            onClick={() => onPick(address)}
            className={`focus-ring min-h-11 max-w-full rounded-control border px-3 py-2 text-left text-role-body text-ink [overflow-wrap:anywhere] disabled:opacity-50 ${
              value === address
                ? "border-accent bg-accent/10 font-semibold"
                : "border-hairline-control bg-surface-panel hover:bg-surface-hover"
            }`}
          >
            {address}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
