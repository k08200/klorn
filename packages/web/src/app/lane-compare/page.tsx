"use client";

/**
 * The owner's mails to which policy v3 would have given another lane
 * (LANE_BESIDE_V2, cohort only; GET /api/lane-beside). A link and two lanes per
 * mail, no subject and no sender: the mail itself opens in the Reader. Reached by
 * its address only; nothing in the app links here.
 */

import type { LaneBesideItem, LaneBesideResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import AuthGuard from "../../components/auth-guard";
import { PAGE_SHELL } from "../../components/page-shell";
import EmptyState from "../../components/ui/empty-state";
import ErrorAlert from "../../components/ui/error-alert";
import LaneChip from "../../components/ui/lane-chip";
import LoadingState from "../../components/ui/loading-state";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";

/** apiFetch names the status in its message (lib/api.ts). */
const isClosed = (error: unknown) => error instanceof Error && error.message.startsWith("API 404:");

function MailRow({ item }: { item: LaneBesideItem }) {
  const { t, locale } = useT();
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(item.receivedAt),
  );
  return (
    <li>
      <Link
        href={`/email/${encodeURIComponent(item.emailId)}?markRead=false`}
        aria-label={t("laneTrial.open", { when })}
        aria-describedby={`lanes-${item.emailId}`}
        className="focus-ring flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 hover:bg-hover focus-visible:-outline-offset-2"
      >
        <time dateTime={item.receivedAt} className="text-role-label text-ink">
          {when}
        </time>
        <span
          id={`lanes-${item.emailId}`}
          className="flex flex-wrap items-center gap-2 text-role-caption text-ink-2"
        >
          {t("laneTrial.now")} <LaneChip tier={item.v2} />
          {t("laneTrial.trial")} <LaneChip tier={item.v3} />
          {item.yours ? (
            <>
              {t("laneTrial.yours")} <LaneChip tier={item.yours} />
            </>
          ) : null}
        </span>
      </Link>
    </li>
  );
}

function LaneTrial() {
  const { t } = useT();
  const query = useQuery({
    queryKey: ["lane-beside"],
    queryFn: () => apiFetch<LaneBesideResponse>("/api/lane-beside"),
    retry: (count, error) => !isClosed(error) && count < 2,
  });
  const data = query.data;
  return (
    // Outside the app shell, so the page brings its own landmark.
    <main id="main" tabIndex={-1} className={PAGE_SHELL}>
      <h1 className="text-role-page font-semibold text-ink">{t("laneTrial.title")}</h1>
      {query.isPending ? <LoadingState rowHeight="h-11" /> : null}
      {isClosed(query.error) ? (
        <EmptyState
          title={t("laneTrial.off")}
          description={t("laneTrial.offHint")}
          headingLevel="h2"
        />
      ) : null}
      {query.error && !isClosed(query.error) ? (
        <ErrorAlert onRetry={() => void query.refetch()}>{t("laneTrial.error")}</ErrorAlert>
      ) : null}
      {data ? (
        <>
          <p className="mt-2 text-role-body text-ink-2 [word-break:keep-all]">
            {t("laneTrial.intro", { days: String(data.days) })} {t("laneTrial.how")}
          </p>
          {data.items.length === 0 ? (
            <EmptyState
              title={t("laneTrial.empty")}
              description={t("laneTrial.emptyHint")}
              headingLevel="h2"
            />
          ) : (
            <ul className="mt-4 divide-y divide-hairline rounded-card border border-hairline bg-surface">
              {data.items.map((item) => (
                <MailRow key={item.emailId} item={item} />
              ))}
            </ul>
          )}
          {data.truncated ? (
            <p className="mt-3 text-role-caption text-ink-2">
              {t("laneTrial.more", { count: String(data.items.length) })}
            </p>
          ) : null}
        </>
      ) : null}
    </main>
  );
}

export default function LaneComparePage() {
  return (
    <AuthGuard>
      <LaneTrial />
    </AuthGuard>
  );
}
