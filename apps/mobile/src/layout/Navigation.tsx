/**
 * The three navigation chromes, one per size class:
 *   TabBar  (compact)  — 49pt bar + home-indicator inset, translucent blur
 *   NavRail (medium, and expanded below 1024) — 76px rail, FoldOpen artboard
 *   Sidebar (expanded ≥1024) — 248px, lanes + accounts, TabletLandscape artboard
 */
import type { LiveTier } from "@klorn/contract";
import { lazy, type MouseEvent, Suspense, useEffect, useState } from "react";
import { useInboxes, useLaneCounts, usePendingApprovals } from "../api/queries";
import { useI18n } from "../i18n/I18nProvider";
import { useRouter } from "../router/Router";
import { formatRoute, LIVE_LANES, type Tab, tabOf } from "../router/routes";
import { useLaneDropTarget } from "../screens/mail/drag";
import { Icon } from "../ui/Icon";
import { SourceBadge } from "../ui/SourceBadge";
import { NAV_ITEMS } from "./nav-items";

function useTabLink() {
  const { route, selectTab } = useRouter();
  const current = tabOf(route);
  return (tab: Tab) => ({
    href: formatRoute({ name: tab }),
    "aria-current": current === tab ? ("page" as const) : undefined,
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      selectTab(tab);
    },
    active: current === tab,
  });
}

/** "99+" past 99; null for nothing to show. Pure. */
export function badgeText(count: number | null | undefined): string | null {
  if (!count || count < 0) return null;
  return count > 99 ? "99+" : String(count);
}

/**
 * The counts on the phone tab bar and the rail: Mail = the PUSH lane (what
 * Today calls urgent), Assistant = approvals waiting. Zero shows nothing.
 */
function useTabBadges(): Partial<Record<Tab, { text: string; label: string }>> {
  const { t } = useI18n();
  const push = useLaneCounts().data?.counts.PUSH.total ?? 0;
  const approvals = usePendingApprovals().data?.length ?? 0;
  const out: Partial<Record<Tab, { text: string; label: string }>> = {};
  const pushText = badgeText(push);
  if (pushText) out.mail = { text: pushText, label: t("nav.pushBadge", { count: push }) };
  const approvalsText = badgeText(approvals);
  if (approvalsText) {
    out.assistant = { text: approvalsText, label: t("nav.approvalsBadge", { count: approvals }) };
  }
  return out;
}

function TabBadge({ badge }: { badge?: { text: string; label: string } }) {
  if (!badge) return null;
  return (
    <>
      <span className="tab-badge" aria-hidden="true">
        {badge.text}
      </span>
      <span className="sr-only">{badge.label}</span>
    </>
  );
}

/** The round search button (plan Q13): beside the tab bar, atop the rail / sidebar. */
function SearchButton({ onSearch, className }: { onSearch: () => void; className: string }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={className}
      onClick={onSearch}
      aria-haspopup="dialog"
      aria-label={t("search.open")}
    >
      <Icon name="search" size={20} strokeWidth={2} />
    </button>
  );
}

export function TabBar({ onSearch }: { onSearch: () => void }) {
  const { t } = useI18n();
  const link = useTabLink();
  const badges = useTabBadges();
  return (
    <nav className="tabbar" aria-label={t("nav.primary")}>
      {NAV_ITEMS.map((item) => {
        const { active, ...props } = link(item.tab);
        return (
          <a key={item.tab} className="tabbar__item" data-active={active || undefined} {...props}>
            <span className="tab-icon">
              <Icon name={item.icon} fill={active ? "var(--accent-tab-fill)" : "none"} />
              <TabBadge badge={badges[item.tab]} />
            </span>
            <span>{t(item.label)}</span>
          </a>
        );
      })}
      <span className="tabbar__search">
        <SearchButton onSearch={onSearch} className="search-button" />
      </span>
    </nav>
  );
}

function Brand({ withName }: { withName: boolean }) {
  const { t } = useI18n();
  return (
    <span className="brand">
      <span className="brand__mark" aria-hidden="true">
        K
      </span>
      {withName ? (
        <span className="brand__name">{t("app.name")}</span>
      ) : (
        <span className="sr-only">{t("app.name")}</span>
      )}
    </span>
  );
}

export function NavRail({ onSearch }: { onSearch: () => void }) {
  const { t } = useI18n();
  const link = useTabLink();
  const badges = useTabBadges();
  return (
    <nav className="rail" aria-label={t("nav.primary")}>
      <Brand withName={false} />
      <SearchButton onSearch={onSearch} className="search-button search-button--rail" />
      {NAV_ITEMS.map((item) => {
        const { active, ...props } = link(item.tab);
        return (
          <a key={item.tab} className="rail__item" data-active={active || undefined} {...props}>
            <span className="rail__pill tab-icon">
              <Icon name={item.icon} size={20} strokeWidth={1.9} />
              <TabBadge badge={badges[item.tab]} />
            </span>
            <span>{t(item.label)}</span>
          </a>
        );
      })}
    </nav>
  );
}

const LANE_DOT: Record<LiveTier, string> = {
  PUSH: "var(--lane-push-dot)",
  MEETING: "var(--lane-meeting-dot)",
  QUEUE: "var(--lane-queue-dot)",
  INFO: "var(--lane-info-dot)",
  SILENT: "var(--lane-silent-dot)",
};

export function Sidebar({ onSearch }: { onSearch: () => void }) {
  const { t, tn } = useI18n();
  const link = useTabLink();
  const { navigate } = useRouter();
  const counts = useLaneCounts().data?.counts;
  const approvals = usePendingApprovals().data?.length ?? 0;
  const inboxes = useInboxes().data?.inboxes ?? [];
  const mailTotal = counts
    ? LIVE_LANES.reduce((n, l) => n + (l === "SILENT" ? 0 : counts[l].total), 0)
    : null;

  const badge = (tab: Tab): string => {
    if (tab === "mail" && mailTotal !== null) return String(mailTotal);
    if (tab === "assistant" && approvals > 0) return t("nav.approvalsBadge", { count: approvals });
    return "";
  };

  return (
    <aside className="sidebar">
      <Brand withName />
      <button type="button" className="sidebar__search" onClick={onSearch} aria-haspopup="dialog">
        <Icon name="search" size={18} strokeWidth={2} />
        {t("search.placeholder")}
      </button>
      <nav className="sidebar__nav" aria-label={t("nav.primary")}>
        {NAV_ITEMS.map((item) => {
          const { active, ...props } = link(item.tab);
          return (
            <a
              key={item.tab}
              className="sidebar__item"
              data-active={active || undefined}
              {...props}
            >
              <Icon name={item.icon} size={20} strokeWidth={1.9} />
              {t(item.label)}
              <span className="sidebar__badge">{badge(item.tab)}</span>
            </a>
          );
        })}
      </nav>
      <section className="sidebar__section" aria-labelledby="sidebar-lanes">
        <h2 id="sidebar-lanes" className="sidebar__heading">
          {t("nav.lanes")}
        </h2>
        {LIVE_LANES.map((lane) => (
          <SidebarLane
            key={lane}
            lane={lane}
            count={counts?.[lane].total}
            onOpen={() => navigate({ name: "mail", lane })}
          />
        ))}
      </section>
      {inboxes.length > 0 ? (
        <section className="sidebar__section" aria-labelledby="sidebar-accounts">
          <h2 id="sidebar-accounts" className="sidebar__heading">
            {t("nav.accounts")}
          </h2>
          {inboxes.map((inbox) => (
            <span key={inbox.id ?? "primary"} className="sidebar__account">
              <SourceBadge inbox={inbox} />
              <span className="sidebar__account-name">{inbox.email ?? inbox.provider}</span>
            </span>
          ))}
        </section>
      ) : null}
    </aside>
  );
}

// The Assistant is its own chunk (app/App.tsx); the sheet loads it on first open.
const AssistantSheet = lazy(() =>
  import("../screens/assistant/AssistantSheet").then((m) => ({ default: m.AssistantSheet })),
);

/** Expanded only: opens the assistant thread in a side sheet beside the content. */
export function AssistantFab() {
  const { t } = useI18n();
  const { route } = useRouter();
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState(false);
  // A link inside the thread (See plans) navigates: the sheet must not stay over the new screen.
  const here = formatRoute(route);
  // biome-ignore lint/correctness/useExhaustiveDependencies: close on every route change
  useEffect(() => setOpen(false), [here]);
  if (route.name === "assistant") return null;
  return (
    <>
      <button
        type="button"
        className="assistant-fab"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setUsed(true);
          setOpen(true);
        }}
      >
        <Icon name="sparkSmall" size={18} strokeWidth={2} className="assistant-fab__icon" />
        {t("nav.assistantFab")}
      </button>
      {used ? (
        <Suspense fallback={null}>
          <AssistantSheet open={open} onClose={() => setOpen(false)} />
        </Suspense>
      ) : null}
    </>
  );
}

/** A sidebar lane: opens Mail on it, and takes a mail dragged onto it (screens/mail/drag.ts). */
function SidebarLane({
  lane,
  count,
  onOpen,
}: {
  lane: LiveTier;
  count: number | undefined;
  onOpen: () => void;
}) {
  const { tn } = useI18n();
  const drop = useLaneDropTarget(lane);
  return (
    <a
      className="sidebar__lane"
      href={formatRoute({ name: "mail", lane })}
      aria-label={count === undefined ? lane : tn("today.lanes.count", count, { lane })}
      onClick={(e) => {
        e.preventDefault();
        onOpen();
      }}
      {...drop.props}
    >
      <span className="sidebar__dot" style={{ background: LANE_DOT[lane] }} aria-hidden="true" />
      {lane}
      <span className="sidebar__badge">{count ?? ""}</span>
    </a>
  );
}
