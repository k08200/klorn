"use client";

import Link from "next/link";
import { LANE_DOT } from "../../app/email/_v2/mail-header";
import { useOpenMailLane } from "../../app/email/_v2/open-lane";
import { MAIL_HREF, preselectMailLane } from "../../app/today/mail-link";
import { useLaneCounts } from "../../app/today/use-today-data";
import { useT } from "../../lib/i18n";
import { sidebarLanes } from "../../lib/sidebar-v3";
import { useLaneName } from "../ui/lane-chip";
import { SIDEBAR_ROW, SIDEBAR_ROW_SELECTED, SidebarSection } from "./sidebar-section";

/**
 * Mail by lane (sidebar v2): a stacked bar of how the mail splits across
 * Push · Meeting · Queue · Info, then one row per lane with its count — the
 * same figure Mail's lane control shows, so the two never disagree.
 * A row opens Mail on that lane, and is marked while Mail shows it. The counts are information, not badges — the
 * only number badge stays needs-you on Today (shell-ia.md §8.2). Shares
 * Today's and Mail's lane-counts cache entry; while it is unknown the section
 * is not drawn (never a fake zero).
 */
export function SidebarLanes() {
  const { t, locale } = useT();
  const laneName = useLaneName();
  const { counts } = useLaneCounts(true);
  const openLane = useOpenMailLane();
  const rows = sidebarLanes(counts);
  if (!rows) return null;
  const number = new Intl.NumberFormat(locale);
  const filled = rows.filter((row) => row.share > 0);

  return (
    <SidebarSection id="sidebar-lanes" title={t("shellV3.sidebar.lanes.title")}>
      <div
        aria-hidden="true"
        data-testid="sidebar-lane-bar"
        className="mx-3 mb-1 mt-1 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-hover"
      >
        {filled.map((row) => (
          <span
            key={row.lane}
            className={`h-full ${LANE_DOT[row.lane]}`}
            style={{ width: `${row.share}%` }}
          />
        ))}
      </div>
      <ul>
        {rows.map((row) => {
          const name = laneName(row.lane);
          const open = row.lane === openLane;
          return (
            <li key={row.lane}>
              <Link
                href={MAIL_HREF}
                onClick={() => preselectMailLane(row.lane)}
                aria-label={t("shellV3.sidebar.lanes.row", {
                  lane: name,
                  total: String(row.total),
                  unread: String(row.unread),
                })}
                aria-current={open ? "page" : undefined}
                className={open ? SIDEBAR_ROW_SELECTED : SIDEBAR_ROW}
              >
                <span
                  aria-hidden="true"
                  className={`size-2 shrink-0 rounded-full ${LANE_DOT[row.lane]}`}
                />
                <span className="flex-1 truncate">{name}</span>
                <span
                  className={`text-role-caption font-medium tabular-nums ${
                    row.unread > 0 ? "text-ink" : "text-ink-3"
                  }`}
                >
                  {number.format(row.total)}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </SidebarSection>
  );
}
