/**
 * The three navigation chromes, one per size class:
 *   TabBar  (compact)  — 49pt bar + home-indicator inset, translucent blur
 *   NavRail (medium, and expanded below 1024) — 76px rail, FoldOpen artboard,
 *           with the account avatar at its foot (shell-ia.md §5.1 rail)
 *   Sidebar (expanded ≥1024) — 248px, sidebar v2: ./Sidebar.tsx
 */
import { lazy, type MouseEvent, Suspense, useEffect, useState } from "react";
import { useLaneCounts, useMe, useNeedsYouCount, usePendingApprovals } from "../api/queries";
import { useI18n } from "../i18n/I18nProvider";
import { useLinkProps, useRouter } from "../router/Router";
import { formatRoute, type Tab, tabOf } from "../router/routes";
import { initialsOf } from "../screens/today/model";
import { Icon } from "../ui/Icon";
import { NAV_ITEMS, navTone, tabCounts } from "./nav-items";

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

type TabBadgeView = { text: string; label: string; needsYou: boolean };

/**
 * The numbers on the phone tab bar and the rail (nav-items.ts tabCounts):
 * under shell v3 only needs-you on Home, as the sidebar shows it; otherwise
 * Mail = the PUSH lane and Assistant = approvals waiting.
 */
function useTabBadges(): Partial<Record<Tab, TabBadgeView>> {
  const { t, tn, locale } = useI18n();
  const shellV3 = useMe().data?.shellV3 === true;
  const needsYou = useNeedsYouCount(shellV3, locale).data ?? null;
  const push = useLaneCounts().data?.counts.PUSH.total ?? 0;
  const approvals = usePendingApprovals().data?.length ?? 0;
  const out: Partial<Record<Tab, TabBadgeView>> = {};
  for (const { tab, kind, count } of tabCounts({ shellV3, needsYou, push, approvals })) {
    const text = badgeText(count);
    if (!text) continue;
    const label =
      kind === "needsYou"
        ? tn("sidebar.needsYou", count)
        : t(kind === "push" ? "nav.pushBadge" : "nav.approvalsBadge", { count });
    out[tab] = { text, label, needsYou: kind === "needsYou" };
  }
  return out;
}

function TabBadge({ badge }: { badge?: TabBadgeView }) {
  if (!badge) return null;
  return (
    <>
      <span
        className="tab-badge"
        data-kind={badge.needsYou ? "needs-you" : undefined}
        aria-hidden="true"
      >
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
              <Icon
                name={item.icon}
                fill={active ? "var(--glass-selected)" : "none"}
                className={navTone(item.tab)}
              />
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
              <Icon name={item.icon} size={20} strokeWidth={1.9} className={navTone(item.tab)} />
              <TabBadge badge={badges[item.tab]} />
            </span>
            <span>{t(item.label)}</span>
          </a>
        );
      })}
      <RailAccount />
    </nav>
  );
}

/**
 * The rail's foot: the user's initials, opening Settings, where the profile
 * (name, organization role or plan, team) lives below the sidebar width.
 */
function RailAccount() {
  const { t } = useI18n();
  const me = useMe();
  const settings = useLinkProps({ name: "settings" });
  if (!me.data) return null;
  return (
    <a className="rail__account" {...settings}>
      <span className="sr-only">{t("nav.accountButton")}</span>
      <span className="rail__avatar" aria-hidden="true">
        {initialsOf(me.data.name, me.data.email)}
      </span>
    </a>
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
        <Icon name="assistant" size={18} strokeWidth={2} className="assistant-fab__icon" />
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
