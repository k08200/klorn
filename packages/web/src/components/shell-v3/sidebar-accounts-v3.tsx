"use client";

import type { InboxesResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { queryKeys } from "../../lib/query-keys";
import { ACCOUNTS_SETTINGS_HREF } from "../../lib/shell-v3";
import {
  SIDEBAR_ACCOUNTS_MAX,
  type SidebarAccountHealth,
  sidebarAccounts,
} from "../../lib/sidebar-v3";
import { sourceGlyph } from "../../lib/source-provider";
import { Icon, Icons } from "../icons";
import { SIDEBAR_HEADER_ACTION, SIDEBAR_ROW, SidebarSection } from "./sidebar-section";

const HEALTH_KEY: Record<SidebarAccountHealth, string> = {
  synced: "shellV3.sidebar.accounts.synced",
  syncing: "shellV3.sidebar.accounts.syncing",
  reconnect: "shellV3.sidebar.accounts.reconnect",
};

/**
 * The connected mail accounts (sidebar v2; the Accord "Connected" pattern),
 * each by the user's own account name with its provider glyph and its state:
 * a quiet tick while synced, words in red while it needs sign-in. A status
 * list, never a switcher (FD-2): every row opens Settings → Accounts. Shares
 * the inboxes cache entry with Mail and Today.
 */
export function SidebarAccountsV3() {
  const { t } = useT();
  const { googleConnected, initSync } = useAuth();
  const query = useQuery({
    queryKey: queryKeys.email.inboxes(),
    queryFn: () => apiFetch<InboxesResponse>("/api/email/inboxes"),
    staleTime: 60_000,
  });
  // Nothing to state while loading or on a failed read: never a guess.
  if (!query.data) return null;
  const accounts = sidebarAccounts(query.data.inboxes ?? [], {
    googleConnected,
    primarySyncing: initSync.status === "syncing",
  });
  if (accounts.length === 0) return null;
  // An account that needs sign-in is always shown, whatever its place.
  const shown = [
    ...accounts.filter((a) => a.health === "reconnect"),
    ...accounts.filter((a) => a.health !== "reconnect"),
  ].slice(0, SIDEBAR_ACCOUNTS_MAX);
  const more = accounts.length - shown.length;

  return (
    <SidebarSection
      id="sidebar-accounts"
      title={t("shellV3.sidebar.accounts.title")}
      action={
        <Link
          href={ACCOUNTS_SETTINGS_HREF}
          aria-label={t("shellV3.sidebar.accounts.manage")}
          title={t("shellV3.sidebar.accounts.manage")}
          className={SIDEBAR_HEADER_ACTION}
        >
          <Icon icon={Icons.add} size={16} />
        </Link>
      }
    >
      <ul>
        {shown.map((account) => {
          const glyph = sourceGlyph(account.provider);
          const status = t(HEALTH_KEY[account.health]);
          return (
            <li key={account.key}>
              <Link
                href={ACCOUNTS_SETTINGS_HREF}
                data-testid="sidebar-account"
                className={SIDEBAR_ROW}
              >
                <span
                  aria-hidden="true"
                  className="flex size-5 shrink-0 items-center justify-center rounded-chip border border-hairline bg-surface-panel text-role-caption font-semibold leading-none text-ink-2"
                >
                  {glyph.glyph}
                </span>
                <span className="min-w-0 flex-1 truncate" title={account.name}>
                  <span className="sr-only">{glyph.name}: </span>
                  {account.name}
                </span>
                {account.health === "reconnect" ? (
                  <span className="shrink-0 text-role-caption font-medium text-state-danger-ink">
                    {status}
                  </span>
                ) : account.health === "syncing" ? (
                  <span className="shrink-0 text-role-caption text-ink-3">{status}</span>
                ) : (
                  <span className="shrink-0 text-state-ok-ink" title={status}>
                    <Icon icon={Icons.check} size={16} />
                    <span className="sr-only">{status}</span>
                  </span>
                )}
              </Link>
            </li>
          );
        })}
        {more > 0 && (
          <li>
            <Link href={ACCOUNTS_SETTINGS_HREF} className={SIDEBAR_ROW}>
              <span className="text-role-caption text-ink-3">
                {t("shellV3.sidebar.accounts.more", { count: String(more) })}
              </span>
            </Link>
          </li>
        )}
      </ul>
    </SidebarSection>
  );
}
