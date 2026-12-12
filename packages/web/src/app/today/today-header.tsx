"use client";

/**
 * Today's header (productization plan §1, P6): the title, the date in the
 * user's zone and the day strip, then each connected account's sync health —
 * waiting for its first sync, the time of its last successful sync, or that it
 * needs a reconnect — on phone and desktop alike. The connected accounts
 * (GET /api/email/inboxes) decide which accounts show; GET
 * /api/email/accounts/health only adds their status, matched by exact linked
 * id, kind and provider. The one exception is a revoked primary Google grant:
 * it leaves the connected list, but health still reports it as needing a
 * reconnect, so that row shows on its own. An account the health list does not
 * answer for is never shown as synced.
 */

import type { AccountHealthEntry, AccountHealthResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import Button from "../../components/ui/button";
import { LANE_DOT_CLASS, useLaneName } from "../../components/ui/lane-chip";
import { SourceBadge } from "../../components/ui/source-badge";
import StatusChip from "../../components/ui/status-chip";
import {
  accountSectionId,
  lastSyncCopy,
  PROVIDER_LABEL,
  statusChip,
} from "../../lib/account-health";
import { apiFetch } from "../../lib/api";
import type { ConnectedAccount } from "../../lib/connected-accounts";
import { useT } from "../../lib/i18n";
import { queryKeys } from "../../lib/query-keys";
import { sourceGlyph } from "../../lib/source-provider";
import type { ConnectedAccountsState } from "../../lib/use-connected-accounts";
import { laneThreads, type TimeContext } from "./mail-column";
import { MAIL_HREF, preselectMailLane } from "./mail-link";
import { todayHeaderSummary, todayLaneCount, todayWaitingKey } from "./model";
import { useLaneCounts, useLaneMail } from "./use-today-data";

export const ACCOUNTS_HREF = "/settings/accounts";

/** Re-read while Today is in the foreground, as Settings' Account health does. */
const HEALTH_REFRESH_MS = 60_000;

/** List key for the revoked-primary row; never collides with an inbox scope. */
const REVOKED_PRIMARY_KEY = "health:primary-reconnect";

export function longDate(time: TimeContext): string {
  return new Intl.DateTimeFormat(time.locale, {
    timeZone: time.timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(time.now);
}

interface TodayHeaderProps {
  time: TimeContext;
  accounts: ConnectedAccountsState;
  /** Hide the day strip, e.g. while nothing is connected. */
  showAccounts: boolean;
}

export function TodayHeader({ time, accounts, showAccounts }: TodayHeaderProps) {
  const { t } = useT();
  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 className="text-role-page text-ink">{t("nav.v2.today")}</h1>
          <p className="text-role-body text-ink-muted">
            <time dateTime={time.now.toISOString().slice(0, 10)}>{longDate(time)}</time>
          </p>
        </div>
        {showAccounts && <DayStrip />}
      </div>
      {/* Always mounted: a revoked primary grant leaves no connected source, yet
          still needs its reconnect row. With nothing to say it renders nothing. */}
      <AccountAttention accounts={accounts} time={time} />
    </header>
  );
}

/**
 * The day in one calm line (founder decision 2026-10-24): counts only for the
 * lanes that need the user — Push (the PUSH block's windowed count, the same
 * cache entry) and Meeting — then one quiet "N waiting in Mail" for Queue +
 * Info that opens Mail. Silent is never counted here. Nothing shows until the
 * lane counts arrive, and a failed read shows nothing; Push is left out while
 * its windowed read is pending or failed rather than showing the whole lane.
 */
function DayStrip() {
  const { t } = useT();
  const laneName = useLaneName();
  const { counts } = useLaneCounts(true);
  const push = useLaneMail("PUSH", true);
  if (!counts) return null;
  const { needs, calm, waiting } = todayHeaderSummary({
    push: todayLaneCount(
      "PUSH",
      laneThreads(counts, "PUSH"),
      push.loading || push.failed ? null : push.total,
    ),
    meeting: todayLaneCount("MEETING", laneThreads(counts, "MEETING"), null),
    queue: laneThreads(counts, "QUEUE"),
    info: laneThreads(counts, "INFO"),
  });
  return (
    <ul
      aria-label={t("today.strip.label")}
      className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-role-caption tabular-nums text-ink-muted"
    >
      {needs.map(({ lane, count }) => (
        <li key={lane} className="flex items-center gap-1.5 text-ink-soft">
          <span aria-hidden="true" className={`size-1.5 rounded-full ${LANE_DOT_CLASS[lane]}`} />
          {t("today.strip.lane", { count: String(count), lane: laneName(lane) })}
        </li>
      ))}
      {calm && <li>{t("today.lane.push.empty")}</li>}
      {waiting > 0 && (
        <li>
          <Link
            href={MAIL_HREF}
            onClick={() => preselectMailLane("QUEUE")}
            className="focus-ring relative rounded-chip text-ink-muted underline-offset-2 transition-colors duration-120 ease-fluid hover:text-ink-soft hover:underline pointer-coarse:after:absolute pointer-coarse:after:-inset-y-3.5 pointer-coarse:after:inset-x-0 pointer-coarse:after:content-['']"
          >
            {t(todayWaitingKey(waiting), { count: String(waiting) })}
          </Link>
        </li>
      )}
    </ul>
  );
}

/**
 * Today's one Account health read. Keyed under queryKeys.email.all, so anything
 * that invalidates mail (a reconnect, a new account) re-reads it too. The
 * interval pauses while the tab is in the background.
 */
function useTodayAccountHealth(enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.email.all, "account-health"] as const,
    queryFn: () => apiFetch<AccountHealthResponse>("/api/email/accounts/health"),
    refetchInterval: HEALTH_REFRESH_MS,
    refetchIntervalInBackground: false,
    enabled,
  });
}

/**
 * The health entry for one connected account: exactly the same linked id
 * (null only for the primary inbox), the same kind and the same provider.
 * Never by position or address — an account without its own entry stays
 * unknown.
 */
function healthFor(
  account: ConnectedAccount,
  entries: readonly AccountHealthEntry[] | undefined,
): AccountHealthEntry | null {
  if (!entries) return null;
  const kind = account.linkedId === null ? "primary" : "linked";
  return (
    entries.find(
      (entry) =>
        entry.id === account.linkedId && entry.kind === kind && entry.provider === account.provider,
    ) ?? null
  );
}

/**
 * A revoked primary Google grant drops out of the connected list
 * (googleConnected=false), but health keeps reporting it as primary / GOOGLE /
 * reconnect. That one entry gets its own row when no visible primary Google
 * account answers for it; any other unmatched entry is ignored.
 */
function revokedPrimary(
  accounts: readonly ConnectedAccount[],
  entries: readonly AccountHealthEntry[] | undefined,
): ConnectedAccount | null {
  if (!entries) return null;
  const entry = entries.find(
    (candidate) =>
      candidate.id === null &&
      candidate.kind === "primary" &&
      candidate.provider === "GOOGLE" &&
      candidate.status === "reconnect",
  );
  if (!entry) return null;
  const visible = accounts.some(
    (account) => account.linkedId === null && account.provider === "GOOGLE",
  );
  if (visible) return null;
  return {
    scope: REVOKED_PRIMARY_KEY,
    linkedId: null,
    provider: "GOOGLE",
    email: entry.email,
    nickname: null,
    needsReconnect: true,
    health: "reconnect",
  };
}

/** A valid instant for `lastSyncedAt`, or null. */
function syncedAt(value: string | null): Date | null {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

function formatSyncTime(at: Date, time: TimeContext): string {
  try {
    return new Intl.DateTimeFormat(time.locale, {
      timeZone: time.timeZone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(at);
  } catch {
    return at.toISOString();
  }
}

/**
 * Every connected account with its sync health, on phone and desktop, plus a
 * revoked primary grant that health still reports. The connected list decides
 * which accounts show: while it loads nothing shows, and when it fails the
 * retry does. Health is read whenever the list is not loading — even when it
 * is empty, since a revocation cannot be inferred from it. A failed health
 * read keeps the accounts listed (with only what the connected list knows,
 * and never a fresh "ok") and offers a retry; neither state hides Today's
 * mail. With no account and no health entry to show, nothing renders.
 */
export function AccountAttention({
  accounts,
  time,
}: {
  accounts: ConnectedAccountsState;
  time: TimeContext;
}) {
  const { t } = useT();
  const health = useTodayAccountHealth(!accounts.loading);
  if (accounts.failed) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2">
        <p className="text-role-meta text-state-danger-ink">{t("today.accounts.error")}</p>
        <Button variant="secondary" size="sm" onClick={accounts.retry}>
          {t("today.retry")}
        </Button>
      </div>
    );
  }
  if (accounts.loading) return null;
  const entries = health.data?.accounts;
  const extra = revokedPrimary(accounts.accounts, entries);
  const rows = extra ? [extra, ...accounts.accounts] : accounts.accounts;
  if (rows.length === 0 && !health.isError) return null;
  const stale = health.isError;
  return (
    <section aria-label={t("today.accounts.label")} className="flex min-w-0 flex-col gap-2">
      {rows.length > 0 && (
        <ul className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:gap-x-4">
          {rows.map((account) => (
            <li key={account.scope} className="min-w-0">
              <AccountHealthRow
                account={account}
                entry={healthFor(account, entries)}
                stale={stale}
                time={time}
              />
            </li>
          ))}
        </ul>
      )}
      {health.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="text-role-meta text-state-danger-ink">{t("accountHealth.loadFailed")}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void health.refetch()}
            disabled={health.isFetching}
          >
            {t("today.retry")}
          </Button>
        </div>
      )}
    </section>
  );
}

/** The status chip's shape and words, or null when the status is unknown. */
function chipFor(
  account: ConnectedAccount,
  entry: AccountHealthEntry | null,
  stale: boolean,
): { chip: "connected" | "failed" | "pending"; labelKey: string } | null {
  // A stale "ok" from before a failed read is not claimed as fresh health.
  if (entry && !(stale && entry.status === "ok")) return statusChip(entry.status);
  // No (usable) health entry: only what the connected list reports, never "synced".
  if (account.health === "reconnect") {
    return { chip: "failed", labelKey: "accountHealth.status.reconnect" };
  }
  if (account.health === "syncing") return { chip: "pending", labelKey: "today.accounts.syncing" };
  return null;
}

function AccountHealthRow({
  account,
  entry,
  stale,
  time,
}: {
  account: ConnectedAccount;
  entry: AccountHealthEntry | null;
  stale: boolean;
  time: TimeContext;
}) {
  const { t } = useT();
  const provider = account.provider;
  const providerName = PROVIDER_LABEL[provider] ?? sourceGlyph(provider).name;
  const chip = chipFor(account, entry, stale);
  // The provider-confirmed address when health has one.
  const email = entry?.email ?? account.email;
  const needsReconnect = entry
    ? entry.status === "reconnect" || entry.action === "reconnect"
    : account.health === "reconnect";
  const section = accountSectionId(provider, account.linkedId === null ? "primary" : "linked");
  // The Klorn address receives mail directly: no sync time to state.
  const direct = entry !== null && provider === "KLORN";
  const at = entry && !direct ? syncedAt(entry.lastSyncedAt) : null;
  const sync = at ? lastSyncCopy(at.toISOString(), time.now.getTime(), provider) : null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1">
      <SourceBadge provider={provider} />
      <span className="min-w-0 text-role-meta [overflow-wrap:anywhere]">
        <span className="font-medium text-ink-soft">{providerName}</span>
        {email && (
          <>
            {" "}
            <span className="text-ink-muted">{email}</span>
          </>
        )}
      </span>
      {chip && <StatusChip status={chip.chip} label={t(chip.labelKey)} />}
      {direct && (
        <span className="text-role-caption text-ink-muted">{t("accountHealth.sync.direct")}</span>
      )}
      {at && sync && (
        <span className="text-role-caption tabular-nums text-ink-muted">
          {t(sync.key, sync.vars)}
          <span aria-hidden="true"> · </span>
          <time dateTime={at.toISOString()}>{formatSyncTime(at, time)}</time>
        </span>
      )}
      {needsReconnect && section && (
        <Link
          href={`${ACCOUNTS_HREF}#${section}`}
          className="focus-ring inline-flex min-h-11 items-center rounded-control px-2 text-role-meta font-medium text-state-danger-ink underline-offset-2 transition-colors duration-120 ease-fluid hover:bg-surface-hover hover:underline"
        >
          {t("accountHealth.action.reconnect")}
          <span className="sr-only"> {email ?? providerName}</span>
        </Link>
      )}
    </div>
  );
}
