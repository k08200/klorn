"use client";

import type { OrgMemberWire, OrgViewResponse } from "@klorn/contract";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { PLAN_USAGE_HREF } from "../../lib/shell-v3";
import { initialsOf, orderMembers, profileSubtitle } from "../../lib/sidebar-v3";
import { userInitials } from "../bottom-tabs";
import { Icon, Icons } from "../icons";

type OrgView = Extract<OrgViewResponse, { me: unknown }>;

/** Teammates' initials stacked beside the name (Roster's foot), at most three. */
const STACK_MAX = 3;

const PLAN_KEY = {
  FREE: "shellV3.sidebar.plan.FREE",
  PRO: "shellV3.sidebar.plan.PRO",
  MAX: "shellV3.sidebar.plan.MAX",
  TEAM: "shellV3.sidebar.plan.TEAM",
  ENTERPRISE: "shellV3.sidebar.plan.ENTERPRISE",
} as const;

/**
 * The foot of the sidebar (sidebar v2): who is signed in — avatar, name, and
 * under it the role in their organization ("Owner · Acme") or else their plan
 * ("Pro plan") — with their teammates' initials beside it. It opens the
 * account menu, which starts with the signed-in address: Settings, Plan &
 * usage, Admin (Klorn operators only), Help, Sign out.
 */
export function SidebarProfile({
  org,
  members,
}: {
  org: OrgView | null;
  members: OrgMemberWire[] | null;
}) {
  const { t } = useT();
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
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
  const initials = userInitials(user);
  const subtitle = profileSubtitle(user, org ? { name: org.org.name, role: org.me.role } : null);
  const subtitleText =
    subtitle.kind === "org"
      ? t("shellV3.sidebar.profile.org", {
          role:
            subtitle.role === "OWNER"
              ? t("shellV3.sidebar.team.owner")
              : t("shellV3.sidebar.team.member"),
          org: subtitle.orgName,
        })
      : t(PLAN_KEY[subtitle.tier]);
  const teammates = members ? orderMembers(members).filter((m) => !m.isYou) : [];
  const menuLink =
    "focus-ring mx-1 flex min-h-9 items-center rounded-chip px-3 text-role-body text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:min-h-11";

  return (
    <div className="border-t border-hairline p-2" ref={rootRef}>
      <div className="relative">
        <button
          ref={buttonRef}
          type="button"
          aria-haspopup="true"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          aria-label={`${user.name || user.email}, ${subtitleText}. ${t("shellV3.sidebar.profile.menu")}`}
          data-testid="sidebar-profile"
          onClick={() => setOpen((value) => !value)}
          className="focus-ring flex w-full items-center gap-2.5 rounded-control px-2 py-2 text-left hover:bg-hover"
        >
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-solid text-role-caption font-bold text-accent-solid-ink"
          >
            {initials || "?"}
          </span>
          <span className="min-w-0 flex-1" aria-hidden="true">
            <span className="block truncate text-role-label font-semibold text-ink">
              {user.name || user.email}
            </span>
            <span className="block truncate text-role-caption text-ink-3">{subtitleText}</span>
          </span>
          {teammates.length > 0 && (
            <span
              aria-hidden="true"
              title={t("shellV3.sidebar.profile.teammates", { count: String(teammates.length) })}
              className="flex shrink-0 -space-x-1.5"
            >
              {teammates.slice(0, STACK_MAX).map((member) => (
                <span
                  key={member.membershipId}
                  className="flex size-6 items-center justify-center rounded-full border-2 border-surface-shell bg-selected text-role-caption font-semibold leading-none text-ink-2"
                >
                  {initialsOf(member.name, member.email).slice(0, 1)}
                </span>
              ))}
            </span>
          )}
          <Icon icon={Icons.expand} size={16} className="shrink-0 text-ink-3" />
        </button>
        {open && (
          <div
            id={menuId}
            className="absolute bottom-full left-0 right-0 z-50 mb-1 rounded-control border border-hairline bg-surface-panel py-1 shadow-menu"
          >
            <p className="truncate px-4 pb-1.5 pt-1 text-role-caption text-ink-3">{user.email}</p>
            <div className="mb-1 border-t border-hairline" />
            <Link href="/settings" onClick={() => setOpen(false)} className={menuLink}>
              {t("settings.title")}
            </Link>
            <Link href={PLAN_USAGE_HREF} onClick={() => setOpen(false)} className={menuLink}>
              {t("shellV3.menu.planUsage")}
            </Link>
            {user.role === "ADMIN" && (
              <Link href="/admin" onClick={() => setOpen(false)} className={menuLink}>
                {t("nav.admin")}
              </Link>
            )}
            <a
              href="https://klorn.ai/blog/"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setOpen(false)}
              className={menuLink}
            >
              {t("shellV3.menu.help")}
            </a>
            <div className="my-1 border-t border-hairline" />
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                logout();
              }}
              className={`${menuLink} w-[calc(100%-0.5rem)] text-left text-state-danger-ink`}
            >
              {t("nav.logout")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
