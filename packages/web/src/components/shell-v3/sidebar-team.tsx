"use client";

import type { OrgMemberWire, OrgViewResponse } from "@klorn/contract";
import Link from "next/link";
import { useT } from "../../lib/i18n";
import { initialsOf, orderMembers, SIDEBAR_MEMBERS_MAX } from "../../lib/sidebar-v3";
import { Icon, Icons } from "../icons";
import { SIDEBAR_HEADER_ACTION, SIDEBAR_ROW, SidebarSection } from "./sidebar-section";

export const TEAM_SETTINGS_HREF = "/settings/team";

type OrgView = Extract<OrgViewResponse, { me: unknown }>;

/**
 * The Team view of the sidebar (sidebar v2; the Roster / Accord "Team" tab):
 * the organization with its seats, then its members — you first, the owner
 * next — each with whether they share free/busy. It shows what an
 * organization is in Klorn and nothing more: a scheduling and billing object
 * that never sees a member's mail (team-mode-v3.md), and says so.
 */
export function SidebarTeam({
  view,
  members,
  loading,
  failed,
  retry,
}: {
  view: OrgView;
  members: OrgMemberWire[] | null;
  loading: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const { t } = useT();
  const { org, me } = view;
  const ordered = members ? orderMembers(members) : [];
  const shown = ordered.slice(0, SIDEBAR_MEMBERS_MAX);
  const more = ordered.length - shown.length;
  const seats =
    org.seats.purchased > 0
      ? t("shellV3.sidebar.team.seats", {
          used: String(org.seats.used),
          total: String(org.seats.purchased),
        })
      : null;

  return (
    <>
      <div className="panel-elevated mx-2 mt-3 rounded-card border border-hairline bg-surface-panel p-3">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-control bg-ink text-role-label font-semibold text-surface-panel"
          >
            {initialsOf(org.name, org.slug).slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-role-label font-semibold text-ink">
              {org.name}
            </span>
            {/* Seats when the team pays for them; else the head count. */}
            {(seats ?? members) && (
              <span className="block truncate text-role-caption text-ink-3">
                {seats ??
                  t("shellV3.sidebar.team.memberCount", { count: String(members?.length ?? 0) })}
              </span>
            )}
          </span>
          <Link
            href={TEAM_SETTINGS_HREF}
            aria-label={t("shellV3.sidebar.team.settings")}
            title={t("shellV3.sidebar.team.settings")}
            className={SIDEBAR_HEADER_ACTION}
          >
            <Icon icon={Icons.settings} size={16} />
          </Link>
        </div>
        <p className="mt-2 text-role-caption text-ink-3">{t("shellV3.sidebar.team.privacy")}</p>
      </div>

      <SidebarSection
        id="sidebar-team-members"
        title={t("shellV3.sidebar.team.members")}
        meta={members ? String(members.length) : undefined}
        action={
          me.role === "OWNER" ? (
            <Link
              href={TEAM_SETTINGS_HREF}
              aria-label={t("shellV3.sidebar.team.invite")}
              title={t("shellV3.sidebar.team.invite")}
              className={SIDEBAR_HEADER_ACTION}
            >
              <Icon icon={Icons.add} size={16} />
            </Link>
          ) : undefined
        }
      >
        {loading ? (
          <div aria-hidden="true" className="space-y-2 px-3 py-1">
            <div className="h-7 animate-pulse rounded-control bg-hover motion-reduce:animate-none" />
            <div className="h-7 animate-pulse rounded-control bg-hover motion-reduce:animate-none" />
          </div>
        ) : failed ? (
          <div role="alert" className="flex items-center gap-2 px-3 py-1">
            <p className="flex-1 text-role-caption text-ink-3">{t("shellV3.sidebar.team.error")}</p>
            <button
              type="button"
              onClick={retry}
              className="focus-ring rounded-chip px-2 py-1 text-role-caption font-medium text-ink-2 hover:bg-hover pointer-coarse:min-h-11"
            >
              {t("shellV3.sidebar.retry")}
            </button>
          </div>
        ) : (
          <ul>
            {shown.map((member) => {
              const sharing = member.sharesFreeBusy
                ? t("shellV3.sidebar.team.sharing")
                : t("shellV3.sidebar.team.notSharing");
              return (
                <li key={member.membershipId}>
                  <Link
                    href={TEAM_SETTINGS_HREF}
                    data-testid="sidebar-member"
                    className={SIDEBAR_ROW}
                  >
                    <span
                      aria-hidden="true"
                      className="flex size-6 shrink-0 items-center justify-center rounded-full bg-selected text-role-caption font-semibold text-ink-2"
                    >
                      {initialsOf(member.name, member.email)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ink">
                        {member.name?.trim() || member.email}
                        {member.isYou && (
                          <span className="ml-1 text-ink-3">({t("shellV3.sidebar.team.you")})</span>
                        )}
                      </span>
                      {member.role === "OWNER" && (
                        <span className="block truncate text-role-caption text-ink-3">
                          {t("shellV3.sidebar.team.owner")}
                        </span>
                      )}
                    </span>
                    <span
                      aria-hidden="true"
                      title={sharing}
                      className={`size-2 shrink-0 rounded-full ${
                        member.sharesFreeBusy ? "bg-state-ok-ink" : "border border-ink-3"
                      }`}
                    />
                    <span className="sr-only">, {sharing}</span>
                  </Link>
                </li>
              );
            })}
            {more > 0 && (
              <li>
                <Link href={TEAM_SETTINGS_HREF} className={SIDEBAR_ROW}>
                  <span className="text-role-caption text-ink-3">
                    {t("shellV3.sidebar.team.more", { count: String(more) })}
                  </span>
                </Link>
              </li>
            )}
          </ul>
        )}
      </SidebarSection>
    </>
  );
}
