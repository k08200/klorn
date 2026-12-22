/**
 * The tablet sidebar (expanded ≥ 1024; sidebar v2, shell-ia.md §5.1 — the
 * web's components/shell-v3/sidebar-v3.tsx):
 *
 *   [K] Klorn
 *   [ Search…                    ]
 *   Today                      [4]   ← the one number badge (needs-you)
 *   Mail · Calendar · Files · Assistant
 *   ( Me | Team )                    ← only for a member of an organization
 *   ─ scrolls ──────────────────────
 *   Me:   MAIL LANES · TODAY · date · ACCOUNTS
 *   Team: org card · MEMBERS · N
 *   ─────────────────────────────────
 *   (JS) Jisu Shin  Owner · Acme  (••)  ⌄  ← Settings · Plan & usage · Help · Log out
 *
 * The brand, search, destinations and profile stay put; only the sections
 * scroll. No account switching anywhere (FD-2).
 */
import { useEffect, useId, useRef, useState } from "react";
import { useLaneCounts, useMe, useNeedsYouCount } from "../api/queries";
import { useOrg } from "../api/queries-hub";
import { useSession } from "../auth/session";
import { signOutDevice } from "../auth/sign-out";
import { useI18n } from "../i18n/I18nProvider";
import { openExternal } from "../platform/external";
import { kv } from "../platform/kv";
import { useLinkProps, useRouter } from "../router/Router";
import { formatRoute, type Tab, tabOf } from "../router/routes";
import { HELP_URL } from "../screens/settings/parts";
import { Icon } from "../ui/Icon";
import { badgeText } from "./Navigation";
import { NAV_ITEMS } from "./nav-items";
import {
  effectiveScope,
  SIDEBAR_SCOPE_STORAGE_KEY,
  SIDEBAR_SCOPES,
  type SidebarScope,
  scopeForKey,
} from "./sidebar-model";
import {
  ProfileIdentity,
  SidebarAccounts,
  SidebarAgenda,
  SidebarLanes,
  TeamCard,
  TeamMembers,
  useProfileSubtitle,
} from "./sidebar-parts";

/** The stored Me / Team choice, kept on this device. */
function useStoredScope(): [unknown, (scope: SidebarScope) => void] {
  const [stored, setStored] = useState<unknown>(null);
  useEffect(() => {
    let alive = true;
    void kv.getItem(SIDEBAR_SCOPE_STORAGE_KEY).then((value) => {
      if (alive) setStored(value);
    });
    return () => {
      alive = false;
    };
  }, []);
  const save = (scope: SidebarScope) => {
    setStored(scope);
    void kv.setItem(SIDEBAR_SCOPE_STORAGE_KEY, scope);
  };
  return [stored, save];
}

export function Sidebar({ onSearch }: { onSearch: () => void }) {
  const { t, tn, locale } = useI18n();
  const { route, selectTab, navigate } = useRouter();
  const current = tabOf(route);
  const me = useMe();
  const user = me.data;
  const counts = useLaneCounts();
  const needsYou = useNeedsYouCount(user?.shellV3 === true, locale);
  const org = useOrg(user?.teams === true);
  const [storedScope, saveScope] = useStoredScope();
  const scope = effectiveScope(storedScope, org.view !== null);
  const panelId = useId();
  const tabRefs = useRef<Record<SidebarScope, HTMLButtonElement | null>>({ me: null, team: null });

  const needsYouCount = needsYou.data ?? null;
  const badge = badgeText(needsYouCount);

  return (
    <aside className="sidebar" aria-label={t("sidebar.label")}>
      <span className="brand">
        <span className="brand__mark" aria-hidden="true">
          K
        </span>
        <span className="brand__name">{t("app.name")}</span>
      </span>
      <button type="button" className="sidebar__search" onClick={onSearch} aria-haspopup="dialog">
        <Icon name="search" size={18} strokeWidth={2} />
        {t("search.placeholder")}
      </button>
      <nav className="sidebar__nav" aria-label={t("nav.primary")}>
        {NAV_ITEMS.map((item) => {
          const active = current === item.tab;
          return (
            <a
              key={item.tab}
              className="sidebar__item"
              data-active={active || undefined}
              href={formatRoute({ name: item.tab })}
              aria-current={active ? "page" : undefined}
              onClick={(e) => {
                e.preventDefault();
                selectTab(item.tab as Tab);
              }}
            >
              <Icon name={item.icon} size={20} strokeWidth={1.9} />
              <span className="sidebar__item-label">{t(item.label)}</span>
              {item.tab === "today" && badge && needsYouCount !== null ? (
                <>
                  <span className="sb-badge" aria-hidden="true">
                    {badge}
                  </span>
                  <span className="sr-only">{tn("sidebar.needsYou", needsYouCount)}</span>
                </>
              ) : null}
            </a>
          );
        })}
      </nav>

      {org.view ? (
        <div className="sb-scope" role="tablist" aria-label={t("sidebar.scope.label")}>
          {SIDEBAR_SCOPES.map((id) => {
            const selected = scope === id;
            return (
              <button
                key={id}
                ref={(node) => {
                  tabRefs.current[id] = node;
                }}
                type="button"
                role="tab"
                id={`sb-scope-${id}`}
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected ? 0 : -1}
                className="sb-scope__tab"
                onClick={() => saveScope(id)}
                onKeyDown={(event) => {
                  const next = scopeForKey(scope, event.key);
                  if (!next) return;
                  event.preventDefault();
                  saveScope(next);
                  tabRefs.current[next]?.focus();
                }}
              >
                {t(id === "me" ? "sidebar.scope.me" : "sidebar.scope.team")}
                {id === "team" ? <span className="sr-only">: {org.view?.org.name}</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}

      <div
        id={panelId}
        className="sb-sections"
        {...(org.view ? { role: "tabpanel", "aria-labelledby": `sb-scope-${scope}` } : {})}
      >
        {scope === "team" && org.view ? (
          <>
            <TeamCard view={org.view} members={org.members} />
            <TeamMembers view={org.view} org={org} />
          </>
        ) : (
          <>
            <SidebarLanes
              counts={counts.data?.counts ?? null}
              exact={counts.data?.exact === true}
              onOpen={(lane) => navigate({ name: "mail", lane })}
            />
            <SidebarAgenda />
            <SidebarAccounts />
          </>
        )}
      </div>

      {user ? <SidebarProfile org={org} /> : null}
    </aside>
  );
}

/**
 * The foot: who is signed in, with "Owner · Acme" (or their plan) and their
 * teammates' initials. It opens the account menu, headed by the address:
 * Settings, Plan & usage, Help, Log out.
 */
function SidebarProfile({ org }: { org: ReturnType<typeof useOrg> }) {
  const { t } = useI18n();
  const { route } = useRouter();
  const { signOut } = useSession();
  const user = useMe().data;
  const subtitle = useProfileSubtitle(user, org.view);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const settings = useLinkProps({ name: "settings" });
  const plans = useLinkProps({ name: "settings", section: "plans" });
  const here = formatRoute(route);

  // biome-ignore lint/correctness/useExhaustiveDependencies: close on every route change
  useEffect(() => setOpen(false), [here]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!user) return null;
  return (
    <div className="sb-profile" ref={rootRef}>
      {open ? (
        <div id={menuId} className="sb-menu">
          <p className="sb-menu__email">{user.email}</p>
          <a className="sb-menu__item" {...settings}>
            {t("settings.title")}
          </a>
          <a className="sb-menu__item" {...plans}>
            {t("sidebar.menu.planUsage")}
          </a>
          <button
            type="button"
            className="sb-menu__item"
            onClick={() => {
              setOpen(false);
              void openExternal(HELP_URL);
            }}
          >
            {t("sidebar.menu.help")}
            <Icon name="external" size={14} strokeWidth={2} className="sb-menu__external" />
          </button>
          <button
            type="button"
            className="sb-menu__item sb-menu__item--danger"
            onClick={() => {
              setOpen(false);
              signOutDevice(signOut);
            }}
          >
            {t("sidebar.menu.logout")}
          </button>
        </div>
      ) : null}
      <button
        ref={buttonRef}
        type="button"
        className="sb-profile__button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${user.name || user.email}, ${subtitle}. ${t("sidebar.profile.menu")}`}
        onClick={() => setOpen((value) => !value)}
      >
        <ProfileIdentity user={user} subtitle={subtitle} members={org.members} />
        <Icon name="chevronDown" size={16} strokeWidth={2} className="sb-profile__chevron" />
      </button>
    </div>
  );
}
