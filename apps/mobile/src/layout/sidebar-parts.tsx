/**
 * The sections of the tablet sidebar (sidebar v2, shell-ia.md §5.1; the
 * web's components/shell-v3/sidebar-*.tsx): today's agenda, accounts,
 * the team card and members, and the profile identity. Settings shows the
 * profile and team parts on phones and the rail, where there is no sidebar.
 *
 * The agenda, account and member counts are information, never badges:
 * the one number badge is Home's needs-you (Sidebar.tsx).
 */
import type { OrgMemberWire } from "@klorn/contract";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useEvents, useInboxes, useMe } from "../api/queries";
import type { OrgState } from "../api/queries-hub";
import type { MeUser } from "../api/wire";
import { TEAM_ADMIN } from "../config";
import { formatClock } from "../i18n/format";
import { useI18n } from "../i18n/I18nProvider";
import { openExternal } from "../platform/external";
import { kv } from "../platform/kv";
import { useLinkProps } from "../router/Router";
import { WEB_TEAM_SETTINGS_URL } from "../screens/settings/parts";
import { dayRangeInZone, initialsOf, isKnownZone } from "../screens/today/model";
import { Icon } from "../ui/Icon";
import { ProviderMark } from "../ui/ProviderMark";
import { useNow } from "../ui/useNow";
import {
  accountsSummary,
  durationParts,
  type OrgCaption,
  orgCaption,
  profileSubtitle,
  SIDEBAR_ACCOUNTS_STORAGE_KEY,
  type SidebarAccountHealth,
  type SidebarAgendaRow,
  sidebarAccounts,
  sidebarAgenda,
  sidebarMembers,
  teammateStack,
} from "./sidebar-model";
import "./sidebar.css";

type OrgView = NonNullable<OrgState["view"]>;

export function deviceZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** One titled group: a sans semibold caps label, quiet meta, an optional action. */
export function SidebarSection({
  id,
  title,
  meta,
  action,
  children,
}: {
  id: string;
  title: string;
  meta?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="sb-section" aria-labelledby={id}>
      <div className="sb-section__head">
        <h2 id={id} className="sb-section__title">
          {title}
          {meta ? <span className="sb-section__meta"> · {meta}</span> : null}
        </h2>
        {action ? <div className="sb-section__action">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** A square icon action in a section header: a link inside the app. */
function HeaderLink({
  to,
  label,
  icon,
}: {
  to: Parameters<typeof useLinkProps>[0];
  label: string;
  icon: "plus" | "calendar" | "gear";
}) {
  const link = useLinkProps(to);
  return (
    <a
      className="sb-icon-button"
      href={link.href}
      onClick={link.onClick}
      aria-label={label}
      title={label}
    >
      <Icon name={icon} size={18} strokeWidth={2} />
    </a>
  );
}

/** Team settings: Settings → Team where the build has it, else the web app. */
function HeaderTeam({ label, icon }: { label: string; icon: "plus" | "gear" }) {
  if (TEAM_ADMIN) {
    return <HeaderLink to={{ name: "settings", section: "team" }} label={label} icon={icon} />;
  }
  return (
    <button
      type="button"
      className="sb-icon-button"
      aria-label={label}
      title={label}
      onClick={() => void openExternal(WEB_TEAM_SETTINGS_URL)}
    >
      <Icon name={icon} size={18} strokeWidth={2} />
    </button>
  );
}

function SectionProblem({ text, onRetry }: { text: string; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="sb-problem" role="alert">
      <p className="sb-problem__text">{text}</p>
      <button type="button" className="sb-problem__retry" onClick={onRetry}>
        {t("sidebar.retry")}
      </button>
    </div>
  );
}

function SkeletonLines({ rows }: { rows: number }) {
  return (
    <div className="sb-skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
        <span key={i} className="skeleton sb-skeleton__line" />
      ))}
    </div>
  );
}

// ── Today's agenda ───────────────────────────────────────────────────────

/**
 * Today's next meetings: start time (or "Now"), a bar in the calendar's
 * colour, the title, "<length> · <service>", and Join only on a known
 * service with a link safeMeetingHref passed, while it runs or within 10
 * minutes of its start. Reads Today's own calendar query (same key).
 */
export function SidebarAgenda() {
  const { t, intlTag } = useI18n();
  const me = useMe();
  const now = useNow();
  const userZone = me.data?.timezone;
  const zone = isKnownZone(userZone) ? userZone : deviceZone();
  const range = dayRangeInZone(now, zone);
  const events = useEvents(range.start, range.end);
  const calendar = useLinkProps({ name: "calendar" });
  const dateLabel = new Intl.DateTimeFormat(intlTag, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: zone,
  }).format(now);

  const loading = events.isPending && !events.data && !events.isError;
  const failed = events.isError && !events.data;
  const agenda = sidebarAgenda(events.data ?? [], now);
  const footer = [
    agenda.more > 0 ? t("sidebar.agenda.more", { count: agenda.more }) : null,
    agenda.allDay > 0 ? t("sidebar.agenda.allDay", { count: agenda.allDay }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <SidebarSection
      id="sb-agenda"
      title={t("sidebar.agenda.title")}
      meta={dateLabel}
      action={
        <HeaderLink
          to={{ name: "calendar" }}
          label={t("sidebar.agenda.openCalendar")}
          icon="calendar"
        />
      }
    >
      {loading ? (
        <SkeletonLines rows={2} />
      ) : failed ? (
        <SectionProblem text={t("sidebar.agenda.error")} onRetry={() => void events.refetch()} />
      ) : agenda.rows.length === 0 ? (
        <p className="sb-empty">
          {agenda.timedToday > 0 ? t("sidebar.agenda.done") : t("sidebar.agenda.none")}
        </p>
      ) : (
        <ul className="sb-list">
          {agenda.rows.map((row) => (
            <AgendaRow key={row.id} row={row} zone={zone} />
          ))}
        </ul>
      )}
      {!loading && !failed && footer ? (
        <a className="sb-row sb-row--quiet" {...calendar}>
          {footer}
        </a>
      ) : null}
    </SidebarSection>
  );
}

function AgendaRow({ row, zone }: { row: SidebarAgendaRow; zone: string }) {
  const { t, intlTag } = useI18n();
  const open = useLinkProps({ name: "calendar", id: row.id });
  const length = durationParts(row.minutes);
  const lengthText = !length
    ? null
    : length.kind === "minutes"
      ? t("sidebar.agenda.minutes", { minutes: length.minutes })
      : length.minutes === 0
        ? t("sidebar.agenda.hours", { hours: length.hours })
        : t("sidebar.agenda.hoursMinutes", { hours: length.hours, minutes: length.minutes });
  const detail = [lengthText, row.provider].filter(Boolean).join(" · ");
  const join = row.joinable && row.joinHref && row.provider ? row.joinHref : null;
  return (
    <li className="sb-agenda">
      <a className="sb-agenda__open" {...open}>
        <span className="sb-agenda__time" data-now={row.now || undefined}>
          {row.now ? t("sidebar.agenda.now") : formatClock(row.start, intlTag, zone)}
        </span>
        <span
          className="sb-agenda__bar"
          style={row.color ? { background: row.color } : undefined}
          aria-hidden="true"
        />
        <span className="sb-agenda__text">
          <span className="sb-agenda__title">{row.title}</span>
          {detail ? <span className="sb-agenda__detail">{detail}</span> : null}
        </span>
      </a>
      {join ? (
        <button
          type="button"
          className="sb-join"
          aria-label={t("sidebar.agenda.joinLabel", {
            title: row.title,
            provider: row.provider ?? "",
          })}
          onClick={() => void openExternal(join)}
        >
          {t("sidebar.agenda.join")}
        </button>
      ) : null}
    </li>
  );
}

// ── Accounts ─────────────────────────────────────────────────────────────

const HEALTH_KEY = {
  synced: "sidebar.accounts.synced",
  syncing: "sidebar.accounts.syncing",
  reconnect: "sidebar.accounts.reconnect",
} as const satisfies Record<SidebarAccountHealth, string>;

/** Open or closed, kept on this device; closed until the user opens it. */
function useStoredOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    void kv.getItem(SIDEBAR_ACCOUNTS_STORAGE_KEY).then((value) => {
      if (alive) setOpen(value === "open");
    });
    return () => {
      alive = false;
    };
  }, []);
  const save = (next: boolean) => {
    setOpen(next);
    void kv.setItem(SIDEBAR_ACCOUNTS_STORAGE_KEY, next ? "open" : "closed");
  };
  return [open, save];
}

function Health({ health }: { health: SidebarAccountHealth }) {
  const { t } = useI18n();
  const status = t(HEALTH_KEY[health]);
  return health === "synced" ? (
    <span className="sb-ok" title={status}>
      <Icon name="check" size={16} strokeWidth={2.2} />
      <span className="sr-only">{status}</span>
    </span>
  ) : (
    <span className="sb-state" data-health={health}>
      {status}
    </span>
  );
}

/**
 * The connected mail accounts, as one row that opens and closes. Closed it
 * says how many there are and the worst state among them, by name when a
 * single account needs sign-in. A status list, never a switcher (FD-2): every
 * row opens Accounts & sources. Shares the inboxes cache entry with Mail and
 * Accounts.
 */
export function SidebarAccounts() {
  const { t } = useI18n();
  const me = useMe();
  const inboxes = useInboxes();
  const accountsLink = useLinkProps({ name: "accounts" });
  const [open, setOpen] = useStoredOpen();
  const listId = useId();
  // Nothing to state while loading or after a failed read: never a guess.
  if (!inboxes.data) return null;
  const rows = sidebarAccounts(inboxes.data.inboxes ?? [], {
    googleConnected: me.data?.googleConnected,
    // The app has no initial-sync signal yet; a primary row reads as synced.
    primarySyncing: false,
  });
  const summary = accountsSummary(rows);
  if (!summary) return null;
  const count =
    rows.length === 1
      ? t("sidebar.accounts.title")
      : t("sidebar.accounts.count", { count: rows.length });
  return (
    <section className="sb-section" aria-label={t("sidebar.accounts.title")}>
      <button
        type="button"
        className="sb-row sb-row--toggle"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
      >
        {open ? null : (
          <span className="sb-marks">
            {summary.marks.map((account) => (
              <ProviderMark key={account.key} provider={account.inbox.provider} />
            ))}
          </span>
        )}
        <span className="sb-row__name">{open ? count : (summary.name ?? count)}</span>
        {open ? null : <Health health={summary.health} />}
        <Icon name="chevronDown" size={16} strokeWidth={2} className="sb-row__chevron" />
      </button>
      {open ? (
        <ul id={listId} className="sb-list">
          {rows.map((account) => (
            <li key={account.key}>
              <a className="sb-row" {...accountsLink}>
                <ProviderMark provider={account.inbox.provider} />
                <span className="sb-row__name">{account.name}</span>
                <Health health={account.health} />
              </a>
            </li>
          ))}
          <li>
            <a className="sb-row" {...accountsLink}>
              <span className="sb-row__plus">
                <Icon name="plus" size={16} strokeWidth={2} />
              </span>
              <span className="sb-row__name">{t("sidebar.accounts.manage")}</span>
            </a>
          </li>
        </ul>
      ) : null}
    </section>
  );
}

// ── Team ─────────────────────────────────────────────────────────────────

function captionText(caption: OrgCaption, t: ReturnType<typeof useI18n>): string | null {
  if (!caption) return null;
  return caption.kind === "seats"
    ? t.t("sidebar.team.seats", { used: caption.used, total: caption.total })
    : t.tn("sidebar.team.memberCount", caption.count);
}

/**
 * The organization: its initial, name, seats (or head count), team settings
 * for an owner (Settings → Team, or the web without VITE_TEAM_ADMIN), and
 * the privacy line — a team is a scheduling and billing object that never
 * sees a member's mail (team-mode-v3.md).
 */
export function TeamCard({ view, members }: { view: OrgView; members: OrgMemberWire[] | null }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { org, me } = view;
  const caption = captionText(orgCaption(org.seats, members ? members.length : null), i18n);
  return (
    <div className="sb-org">
      <div className="sb-org__head">
        <span className="sb-org__mark" aria-hidden="true">
          {initialsOf(org.name, org.slug).slice(0, 1)}
        </span>
        <span className="sb-org__text">
          <span className="sb-org__name">{org.name}</span>
          {caption ? <span className="sb-org__caption">{caption}</span> : null}
        </span>
        {me.role === "OWNER" ? <HeaderTeam label={t("sidebar.team.settings")} icon="gear" /> : null}
      </div>
      <p className="sb-org__privacy">
        <Icon name="lock" size={14} strokeWidth={2} />
        {t("sidebar.team.privacy")}
      </p>
    </div>
  );
}

/** MEMBERS · N: you, the owner, then by name; free/busy as a dot and words; invite for an owner. */
export function TeamMembers({ view, org }: { view: OrgView; org: OrgState }) {
  const { t } = useI18n();
  const members = org.members;
  const { rows, more } = sidebarMembers(members ?? []);
  return (
    <SidebarSection
      id="sb-members"
      title={t("sidebar.team.members")}
      meta={members ? String(members.length) : undefined}
      action={
        view.me.role === "OWNER" ? (
          <HeaderTeam label={t("sidebar.team.invite")} icon="plus" />
        ) : undefined
      }
    >
      {org.membersLoading ? (
        <SkeletonLines rows={2} />
      ) : org.membersFailed ? (
        <SectionProblem text={t("sidebar.team.error")} onRetry={org.retryMembers} />
      ) : (
        <ul className="sb-list">
          {rows.map((member) => {
            const sharing = member.sharesFreeBusy
              ? t("sidebar.team.sharing")
              : t("sidebar.team.notSharing");
            return (
              <li key={member.membershipId} className="sb-member">
                <span className="sb-avatar sb-avatar--member" aria-hidden="true">
                  {initialsOf(member.name, member.email)}
                </span>
                <span className="sb-member__text">
                  <span className="sb-member__name">
                    {member.name?.trim() || member.email}
                    {member.isYou ? (
                      <span className="sb-member__you"> ({t("sidebar.team.you")})</span>
                    ) : null}
                  </span>
                  <span className="sb-member__sub">
                    {member.role === "OWNER" ? `${t("sidebar.team.owner")} · ` : ""}
                    <span
                      className="sb-busy"
                      data-sharing={member.sharesFreeBusy || undefined}
                      aria-hidden="true"
                    />
                    {sharing}
                  </span>
                </span>
              </li>
            );
          })}
          {more > 0 ? (
            <li className="sb-row sb-row--quiet sb-row--static">
              {t("sidebar.team.more", { count: more })}
            </li>
          ) : null}
        </ul>
      )}
    </SidebarSection>
  );
}

// ── Profile ──────────────────────────────────────────────────────────────

const PLAN_KEY = {
  FREE: "sidebar.plan.FREE",
  PRO: "sidebar.plan.PRO",
  MAX: "sidebar.plan.MAX",
  TEAM: "sidebar.plan.TEAM",
  ENTERPRISE: "sidebar.plan.ENTERPRISE",
} as const;

/** "Owner · Acme" in an organization, else "Pro plan". */
export function useProfileSubtitle(user: MeUser | undefined, view: OrgView | null): string {
  const { t } = useI18n();
  if (!user) return "";
  const subtitle = profileSubtitle(user, view ? { name: view.org.name, role: view.me.role } : null);
  return subtitle.kind === "org"
    ? t("sidebar.profile.org", {
        role: subtitle.role === "OWNER" ? t("sidebar.team.owner") : t("sidebar.team.member"),
        org: subtitle.orgName,
      })
    : t(PLAN_KEY[subtitle.tier]);
}

/** Avatar, name, subtitle (and the address, in Settings) and up to three teammates' initials. */
export function ProfileIdentity({
  user,
  subtitle,
  members,
  size = "sidebar",
  email = false,
}: {
  user: MeUser;
  subtitle: string;
  members: OrgMemberWire[] | null;
  size?: "sidebar" | "settings";
  email?: boolean;
}) {
  const { tn } = useI18n();
  const stack = teammateStack(members);
  return (
    <>
      <span className={`sb-avatar sb-avatar--${size}`} aria-hidden="true">
        {initialsOf(user.name, user.email)}
      </span>
      <span className="sb-profile__text">
        <span className="sb-profile__name">{user.name || user.email}</span>
        <span className="sb-profile__sub">{subtitle}</span>
        {email ? <span className="set-profile__email">{user.email}</span> : null}
      </span>
      {stack.shown.length > 0 ? (
        <span
          className="sb-stack"
          title={tn("sidebar.profile.teammates", stack.total)}
          aria-hidden="true"
        >
          {stack.shown.map((m) => (
            <span key={m.membershipId} className="sb-stack__item">
              {initialsOf(m.name, m.email).slice(0, 1)}
            </span>
          ))}
        </span>
      ) : null}
    </>
  );
}
