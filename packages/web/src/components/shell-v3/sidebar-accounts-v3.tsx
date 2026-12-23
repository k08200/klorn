"use client";

import type { InboxesResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { queryKeys } from "../../lib/query-keys";
import { ACCOUNTS_SETTINGS_HREF } from "../../lib/shell-v3";
import {
  accountsSummary,
  SIDEBAR_ACCOUNTS_STORAGE_KEY,
  type SidebarAccountHealth,
  sidebarAccounts,
} from "../../lib/sidebar-v3";
import { Icon, Icons } from "../icons";
import { ProviderMark } from "../ui/provider-mark";
import { SIDEBAR_ROW } from "./sidebar-section";

const HEALTH_KEY: Record<SidebarAccountHealth, string> = {
  synced: "shellV3.sidebar.accounts.synced",
  syncing: "shellV3.sidebar.accounts.syncing",
  reconnect: "shellV3.sidebar.accounts.reconnect",
};

/** Open or closed, kept on this device; closed until the user opens it. */
function useStoredOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    try {
      setOpen(window.localStorage.getItem(SIDEBAR_ACCOUNTS_STORAGE_KEY) === "open");
    } catch {
      // Storage unavailable: closed.
    }
  }, []);
  const save = (next: boolean) => {
    setOpen(next);
    try {
      window.localStorage.setItem(SIDEBAR_ACCOUNTS_STORAGE_KEY, next ? "open" : "closed");
    } catch {
      // Not remembered; still toggled.
    }
  };
  return [open, save];
}

/** A quiet tick while synced; words while syncing, in red while it needs sign-in. */
function Health({ health }: { health: SidebarAccountHealth }) {
  const { t } = useT();
  const status = t(HEALTH_KEY[health]);
  if (health === "synced") {
    return (
      <span className="shrink-0 text-state-ok-ink" title={status}>
        <Icon icon={Icons.check} size={16} />
        <span className="sr-only">{status}</span>
      </span>
    );
  }
  return (
    <span
      className={`shrink-0 text-role-caption ${
        health === "reconnect" ? "font-medium text-state-danger-ink" : "text-ink-3"
      }`}
    >
      {status}
    </span>
  );
}

/**
 * The connected mail accounts, as one row that opens and closes (founder,
 * 2026-12-22). Closed it says how many there are and the state of the worst
 * one, by name when a single account needs sign-in. Open, each account by the
 * user's own name with its service's mark. A status list, never a switcher
 * (FD-2): every row opens Settings → Accounts. Shares the inboxes cache entry
 * with Mail and Today.
 */
export function SidebarAccountsV3() {
  const { t } = useT();
  const { googleConnected, initSync } = useAuth();
  const [open, setOpen] = useStoredOpen();
  const listId = useId();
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
  const summary = accountsSummary(accounts);
  if (!summary) return null;
  const count =
    accounts.length === 1
      ? t("shellV3.sidebar.accounts.title")
      : t("shellV3.sidebar.accounts.count", { count: String(accounts.length) });
  const label = open ? count : (summary.name ?? count);

  return (
    <section aria-label={t("shellV3.sidebar.accounts.title")} className="px-2 pt-4">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        data-testid="sidebar-accounts-toggle"
        className={SIDEBAR_ROW}
      >
        {!open && (
          <span className="flex shrink-0 gap-1">
            {summary.marks.map((account) => (
              <ProviderMark key={account.key} provider={account.provider} />
            ))}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate" title={label}>
          {label}
        </span>
        {!open && <Health health={summary.health} />}
        <Icon
          icon={Icons.expand}
          size={16}
          className={`text-ink-3 transition-transform duration-120 ease-fluid motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      {open && (
        <ul id={listId}>
          {accounts.map((account) => (
            <li key={account.key}>
              <Link
                href={ACCOUNTS_SETTINGS_HREF}
                data-testid="sidebar-account"
                className={SIDEBAR_ROW}
              >
                <ProviderMark provider={account.provider} />
                <span className="min-w-0 flex-1 truncate" title={account.name}>
                  {account.name}
                </span>
                <Health health={account.health} />
              </Link>
            </li>
          ))}
          <li>
            <Link href={ACCOUNTS_SETTINGS_HREF} className={SIDEBAR_ROW}>
              <span className="flex size-5 shrink-0 items-center justify-center">
                <Icon icon={Icons.add} size={16} />
              </span>
              <span className="min-w-0 flex-1 truncate">
                {t("shellV3.sidebar.accounts.manage")}
              </span>
            </Link>
          </li>
        </ul>
      )}
    </section>
  );
}
