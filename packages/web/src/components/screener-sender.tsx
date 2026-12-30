"use client";

import Link from "next/link";
import { useT } from "../lib/i18n";
import { formatRelativeIntl } from "../lib/text";
import type { PendingSender } from "../lib/use-screener";

/**
 * Who a new sender is and what they want (#2230): name, address and the subject
 * of their latest mail, which it opens. The address always shows, because
 * anyone can write any name in front of it.
 */
export function ScreenerSender({ row }: { row: PendingSender }) {
  const { t, locale } = useT();
  const { latest } = row;
  const name = latest?.name && latest.name.toLowerCase() !== row.sender ? latest.name : null;
  const meta = row.lastReceivedAt
    ? t("screener.meta", {
        count: String(row.messageCount),
        when: formatRelativeIntl(row.lastReceivedAt, locale, t("screener.justNow")),
      })
    : t("screener.metaNoDate", { count: String(row.messageCount) });
  const lines = (
    <>
      <span className="block truncate text-role-body font-medium text-ink" title={row.sender}>
        {name ?? row.sender}
      </span>
      {name && (
        <span className="block truncate text-role-caption text-ink-muted" title={row.sender}>
          {row.sender}
        </span>
      )}
      {latest && (
        <span className="block truncate text-role-meta text-ink-soft">
          {latest.subject || t("common.noSubject")}
        </span>
      )}
      <span className="block text-role-caption text-ink-muted">{meta}</span>
    </>
  );
  if (!latest) return <div>{lines}</div>;
  return (
    <Link
      href={`/email/${encodeURIComponent(latest.emailId)}`}
      className="focus-ring -mx-2 block min-h-11 rounded-control px-2 py-1 hover:bg-hover"
    >
      {lines}
    </Link>
  );
}
