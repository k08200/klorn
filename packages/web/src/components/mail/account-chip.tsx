/**
 * The account chip (MAIL_V3, mail.md MD-4 / §7.1): a 1–2 character monogram
 * and the account's label (≤10 characters), neutral — never a colour, so a
 * lane stays the only colour on a row. A reconnect-needed account carries a
 * warning glyph, and the reason is in the accessible name, not in colour alone.
 */

import { useT } from "../../lib/i18n";
import type { AccountChipInfo } from "./mail-v3-model";

export function AccountChip({
  account,
  className = "",
}: {
  account: AccountChipInfo;
  className?: string;
}) {
  const { t } = useT();
  const spoken = account.needsReconnect
    ? `${t("mailV3.account.spoken", { name: account.name })}, ${t("mailV2.accounts.needsReconnect")}`
    : t("mailV3.account.spoken", { name: account.name });
  return (
    <span
      data-account-chip
      title={account.email ? `${account.name} · ${account.email}` : account.name}
      className={`inline-flex h-5 max-w-[7.5rem] shrink-0 items-center gap-1 rounded-chip border border-hairline-control bg-surface-panel pr-1.5 text-role-caption text-ink-2 forced-colors:border-[CanvasText] ${className}`}
    >
      <span
        aria-hidden="true"
        className="flex h-full min-w-5 items-center justify-center rounded-l-chip bg-hover px-1 font-semibold text-ink-2"
      >
        {account.monogram}
      </span>
      <span aria-hidden="true" className="truncate">
        {account.short}
      </span>
      {account.needsReconnect && (
        <span aria-hidden="true" className="text-state-warn-ink">
          ⚠
        </span>
      )}
      <span className="sr-only">{spoken}</span>
    </span>
  );
}

export default AccountChip;
