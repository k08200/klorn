"use client";

import type { InboxesResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { queryKeys } from "../../lib/query-keys";
import { ACCOUNTS_SETTINGS_HREF, accountChipModel } from "../../lib/shell-v3";

/**
 * The sidebar's account chip (shell-ia.md §3.3, D6): one line for every
 * connected account — "5 accounts" — and, only while one needs the user, one
 * warning line above it naming that account by the user's own label. A status
 * summary, never a switcher (FD-2): both open Settings → Accounts. Shares the
 * inboxes cache Mail and the legacy Accounts group read.
 */
export default function AccountChip() {
  const { t } = useT();
  const query = useQuery({
    queryKey: queryKeys.email.inboxes(),
    queryFn: () => apiFetch<InboxesResponse>("/api/email/inboxes"),
    staleTime: 60_000,
  });
  // Nothing to state while loading or on a failed read: never a guess.
  if (!query.data) return null;
  const model = accountChipModel(query.data.inboxes ?? []);
  if (model.count === 0) return null;
  const countLabel =
    model.count === 1
      ? t("shellV3.accounts.countOne")
      : t("shellV3.accounts.countMany", { count: String(model.count) });

  return (
    <div className="flex flex-col gap-1 px-2 pb-2">
      {model.problem && (
        <Link
          href={ACCOUNTS_SETTINGS_HREF}
          data-testid="account-chip-problem"
          className="focus-ring flex min-h-9 items-center gap-2 rounded-control px-3 text-role-caption font-medium text-state-danger-ink hover:bg-hover pointer-coarse:min-h-11"
        >
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-state-danger-ink" />
          <span className="truncate">
            {t("shellV3.accounts.needsSignIn", { name: model.problem })}
          </span>
        </Link>
      )}
      <Link
        href={ACCOUNTS_SETTINGS_HREF}
        data-testid="account-chip"
        aria-label={`${countLabel} · ${t("shellV3.accounts.manage")}`}
        className="focus-ring flex min-h-9 items-center gap-2 rounded-control px-3 text-role-caption text-ink-mid hover:bg-hover hover:text-ink pointer-coarse:min-h-11"
      >
        <span aria-hidden="true" className="flex -space-x-1">
          {model.names.map((name, index) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: two accounts may share a name
              key={`${name}-${index}`}
              className="flex size-5 items-center justify-center rounded-full border border-surface-panel bg-surface-hover text-role-caption leading-none font-semibold uppercase text-ink-mid"
            >
              {name.slice(0, 1)}
            </span>
          ))}
        </span>
        <span className="truncate">{countLabel}</span>
      </Link>
    </div>
  );
}
